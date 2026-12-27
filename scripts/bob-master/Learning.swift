import Foundation

// What Bob did in one app or on one website for a request, with what came of each action. The helper makes notes of it on how that place works.
struct PlaceWork: Encodable {
    struct Control: Encodable, Equatable { let role: String?, label: String }
    struct Tried: Encodable {
        let kind: String
        // Missing for what Bob did by the picture alone.
        let role: String?
        let label: String
        var changed: Bool
        // What Bob entered. It never becomes part of a note.
        var typed: String?
        // The controls that came into the window with it.
        var brought: [Control]?
        var problem: String?
    }
    // The app by its identifier, or the website by its host.
    let place, name, goal: String
    var done = false
    // How often a model looked at the window.
    var looks = 0
    var tried: [Tried] = []
}

// The work of one request, place by place: a page can lead to another website.
struct WorkLog {
    let goal: String
    private(set) var works: [PlaceWork] = []
    private var last: Int?
    // Every control that was in view so far. What a panel holds belongs to the first press that opened it.
    private var seen = Set<[String?]>()

    // As many as the helper takes.
    private static let mostBrought = 60

    init(goal: String) { self.goal = Self.cut(goal, to: 6_000) }

    private mutating func at(_ place: (id: String, name: String)) -> Int {
        if let known = works.firstIndex(where: { $0.place == place.id }) { return known }
        works.append(.init(place: place.id, name: Self.cut(place.name, to: 160), goal: goal))
        return works.count - 1
    }

    mutating func look(at place: (id: String, name: String)) { works[at(place)].looks += 1 }

    mutating func add(_ attempt: Interaction.Attempt, role: String?, typed: String?, in place: (id: String, name: String)) {
        let place = at(place)
        last = place
        guard works[place].tried.count < AppControl.mostActions else { return }
        works[place].tried.append(.init(kind: attempt.kind, role: role.flatMap { ["Sight", "VisibleText"].contains($0) ? nil : $0 }, label: attempt.label, changed: attempt.changed,
                                        typed: typed.map { Self.cut($0, to: 4_000) }, problem: attempt.problem.map { Self.cut($0, to: 320) }))
    }

    // Bob went to a control he knows. A press at its end counts as one of that control, and where the control was not there the whole way is told.
    mutating func add(_ attempt: Interaction.Attempt, by way: Way, in place: (id: String, name: String)) {
        let last = way.parts.last!
        add(attempt.kind == "press" ? .init(kind: "press", label: last.label, changed: true) : attempt, role: last.role, typed: nil, in: place)
    }

    // What came into the window after the last action. A page often shows it only a while later.
    mutating func brought(_ controls: [PlaceWork.Control]) {
        guard let last, let index = works[last].tried.indices.last, !controls.isEmpty else { return }
        let known = works[last].tried[index].brought ?? []
        works[last].tried[index].changed = true
        works[last].tried[index].brought = Array((known + controls.filter { !known.contains($0) }).prefix(Self.mostBrought))
    }

    // The app's own controls first. A row, a line of text or a picture is the person's or a result.
    mutating func brought(from before: [AppControl], to after: [AppControl]) {
        seen.formUnion(before.map { [$0.role, $0.label] })
        let new = after.filter { !["AXStaticText", "AXRow", "AXCell", "AXImage", "AXHeading"].contains($0.role) && !seen.contains([$0.role, $0.label]) }
        seen.formUnion(after.map { [$0.role, $0.label] })
        brought((new.filter { $0.role != "AXLink" } + new.filter { $0.role == "AXLink" }).prefix(Self.mostBrought).map { .init(role: $0.role, label: $0.label) })
    }

    mutating func finish() { for index in works.indices { works[index].done = true } }

    // The helper counts in UTF-16 units.
    private static func cut(_ text: String, to most: Int) -> String { String(decoding: text.utf16.prefix(most), as: UTF16.self) }
}
