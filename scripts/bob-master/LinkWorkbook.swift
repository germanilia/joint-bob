import Foundation

// One sheet, inline strings and external hyperlinks. Page text and a model's words never become an Excel formula.
enum LinkWorkbook {
    private static let sheetNS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    private static let relNS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    private static let packageNS = "http://schemas.openxmlformats.org/package/2006"
    private static let types = "application/vnd.openxmlformats-officedocument.spreadsheetml"

    private static func escape(_ text: String) -> String {
        text.components(separatedBy: .controlCharacters).joined(separator: " ")
            .replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;").replacingOccurrences(of: "\"", with: "&quot;")
    }

    private static func row(_ number: Int, _ title: String, _ address: String, _ views: String?, _ uploaded: String?) -> String {
        var extra = views.map { "<c r=\"C\(number)\" t=\"inlineStr\"><is><t>\(escape($0))</t></is></c>" } ?? ""
        if let uploaded {
            let column = views == nil ? "C" : "D"
            extra += "<c r=\"\(column)\(number)\" t=\"inlineStr\"><is><t>\(escape(uploaded))</t></is></c>"
        }
        return """
        <row r="\(number)"><c r="A\(number)" t="inlineStr"><is><t>\(escape(title))</t></is></c>
        <c r="B\(number)" t="inlineStr"><is><t>\(escape(address))</t></is></c>\(extra)</row>
        """
    }

    static func write(_ links: [PageExcerpt.Link], in directory: URL) throws -> URL {
        // A column for what the page showed of any link. The others have an empty cell there.
        let counted = links.contains { $0.views != nil }, dated = links.contains { $0.uploaded != nil }
        var rows = row(1, "Title", "URL", counted ? "Views" : nil, dated ? "Uploaded" : nil), cells = "", targets = ""
        for (i, link) in links.enumerated() {
            let address = link.url.absoluteString
            rows += row(i + 2, link.title, address, counted ? link.views ?? "" : nil, dated ? link.uploaded ?? "" : nil)
            cells += #"<hyperlink ref="B\#(i + 2)" r:id="link\#(i)"/>"#
            targets += #"<Relationship Id="link\#(i)" Type="\#(relNS)/hyperlink" Target="\#(escape(address))" TargetMode="External"/>"#
        }
        let widths = #"<col min="1" max="1" width="65" customWidth="1"/><col min="2" max="2" width="56" customWidth="1"/>"#
            + #"<col min="3" max="4" width="18" customWidth="1"/>"#
        return try write(parts(widths: widths, rows: rows, links: "<hyperlinks>\(cells)</hyperlinks>", targets: targets), named: "Bob Links", in: directory)
    }

    // A table: its first line names the columns. A plain figure is a number for the app, so that it can be added up.
    static func write(_ lines: [[String]], in directory: URL) throws -> URL {
        let rows = lines.enumerated().map { line, values in
            let cells = values.enumerated().map { column, text in
                let place = "\(UnicodeScalar(UInt8(65 + column)))\(line + 1)"
                return text.range(of: "^-?(0|[1-9][0-9]{0,14})([.][0-9]+)?$", options: .regularExpression) == nil
                    ? "<c r=\"\(place)\" t=\"inlineStr\"><is><t>\(escape(text))</t></is></c>" : "<c r=\"\(place)\"><v>\(text)</v></c>"
            }
            return "<row r=\"\(line + 1)\">\(cells.joined())</row>"
        }
        let widths = #"<col min="1" max="\#(lines.map(\.count).max() ?? 1)" width="24" customWidth="1"/>"#
        return try write(parts(widths: widths, rows: rows.joined()), named: "Bob Table", in: directory)
    }

    private static func parts(widths: String, rows: String, links: String = "", targets: String = "") -> [String: String] {
        [
            "[Content_Types].xml": """
            <Types xmlns="\(packageNS)/content-types">
            <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
            <Override PartName="/xl/workbook.xml" ContentType="\(types).sheet.main+xml"/>
            <Override PartName="/xl/worksheets/sheet1.xml" ContentType="\(types).worksheet+xml"/></Types>
            """,
            "_rels/.rels": """
            <Relationships xmlns="\(packageNS)/relationships"><Relationship Id="book" Type="\(relNS)/officeDocument" Target="xl/workbook.xml"/></Relationships>
            """,
            "xl/workbook.xml": """
            <workbook xmlns="\(sheetNS)" xmlns:r="\(relNS)"><sheets><sheet name="Results" sheetId="1" r:id="results"/></sheets></workbook>
            """,
            "xl/_rels/workbook.xml.rels": """
            <Relationships xmlns="\(packageNS)/relationships"><Relationship Id="results" Type="\(relNS)/worksheet" Target="worksheets/sheet1.xml"/></Relationships>
            """,
            "xl/worksheets/sheet1.xml": """
            <worksheet xmlns="\(sheetNS)" xmlns:r="\(relNS)"><cols>\(widths)</cols><sheetData>\(rows)</sheetData>\(links)</worksheet>
            """,
            "xl/worksheets/_rels/sheet1.xml.rels": """
            <Relationships xmlns="\(packageNS)/relationships">\(targets)</Relationships>
            """,
        ]
    }

    private static func write(_ parts: [String: String], named name: String, in directory: URL) throws -> URL {
        let files = FileManager.default
        let temp = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try files.createDirectory(at: temp, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? files.removeItem(at: temp) }
        for (part, xml) in parts {
            let file = temp.appendingPathComponent(part)
            try files.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try xml.write(to: file, atomically: true, encoding: .utf8)
        }
        let zip = Process()
        zip.executableURL = URL(fileURLWithPath: "/usr/bin/zip")
        zip.currentDirectoryURL = temp
        zip.arguments = ["-q", "-r", "book.xlsx", "[Content_Types].xml", "_rels", "xl"]
        zip.environment = ["COPYFILE_DISABLE": "1"]
        try zip.run()
        zip.waitUntilExit()
        guard zip.terminationStatus == 0 else { throw MasterError("Could not create the spreadsheet.") }
        let file = directory.appendingPathComponent("\(name) \(UUID().uuidString.prefix(8)).xlsx")
        try files.moveItem(at: temp.appendingPathComponent("book.xlsx"), to: file)
        return file
    }
}
