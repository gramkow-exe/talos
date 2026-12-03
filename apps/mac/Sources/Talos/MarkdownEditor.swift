import SwiftUI
import AppKit

// Obsidian-style "Live Preview" Markdown editor.
// The raw markdown is the source of truth; styling is applied as attributes. Syntax markers
// (`**`, `#`, `[[ ]]`, `^t-ids`) are hidden on lines where the caret is not, checklists are drawn
// as clickable checkboxes, images/embeds are drawn below their line.

extension NSAttributedString.Key {
    static let mdHidden = NSAttributedString.Key("mdHidden")
    static let mdCheckbox = NSAttributedString.Key("mdCheckbox")   // Bool (done)
    static let mdBullet = NSAttributedString.Key("mdBullet")
    static let mdWikilink = NSAttributedString.Key("mdWikilink")   // String (target)
    static let mdImage = NSAttributedString.Key("mdImage")         // String (attachment id or embed title)
    static let mdCodeBlock = NSAttributedString.Key("mdCodeBlock")
    static let mdChip = NSAttributedString.Key("mdChip")           // NSColor
    static let mdFile = NSAttributedString.Key("mdFile")           // String (attachment id)
}

struct MarkdownEditor: NSViewRepresentable {
    @Binding var text: String
    var resetKey: String
    var noteTitles: () -> [String] = { [] }
    var imageFor: (String) -> NSImage? = { _ in nil }
    var onOpenLink: (String) -> Void = { _ in }
    var onOpenFile: (String) -> Void = { _ in }
    /// Called with dropped/pasted files or image data; returns the markdown to insert.
    var onDropFiles: ([URL]) async -> [String] = { _ in [] }
    var onPasteImage: (Data) async -> String? = { _ in nil }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeNSView(context: Context) -> NSScrollView {
        let storage = NSTextStorage()
        let layout = MDLayoutManager()
        layout.delegate = context.coordinator
        storage.addLayoutManager(layout)
        let container = NSTextContainer(size: NSSize(width: 0, height: CGFloat.greatestFiniteMagnitude))
        container.widthTracksTextView = true
        layout.addTextContainer(container)

        let tv = MDTextView(frame: .zero, textContainer: container)
        tv.coordinator = context.coordinator
        tv.isRichText = false
        tv.allowsUndo = true
        tv.isAutomaticQuoteSubstitutionEnabled = false
        tv.isAutomaticDashSubstitutionEnabled = false
        tv.isAutomaticTextReplacementEnabled = false
        tv.isAutomaticSpellingCorrectionEnabled = false
        tv.isContinuousSpellCheckingEnabled = true
        tv.drawsBackground = false
        tv.textContainerInset = NSSize(width: 28, height: 22)
        tv.font = MDStyle.body
        tv.typingAttributes = MDStyle.base
        tv.isVerticallyResizable = true
        tv.isHorizontallyResizable = false
        tv.autoresizingMask = [.width]
        tv.minSize = NSSize(width: 0, height: 0)
        tv.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
        tv.registerForDraggedTypes([.fileURL, .png, .tiff])
        tv.delegate = context.coordinator
        tv.string = text
        layout.imageFor = imageFor

        let scroll = NSScrollView()
        scroll.documentView = tv
        scroll.hasVerticalScroller = true
        scroll.drawsBackground = false
        scroll.autohidesScrollers = true
        context.coordinator.textView = tv
        context.coordinator.lastResetKey = resetKey
        context.coordinator.restyle()
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        let c = context.coordinator
        c.parent = self
        guard let tv = c.textView else { return }
        (tv.layoutManager as? MDLayoutManager)?.imageFor = imageFor
        if c.lastResetKey != resetKey {
            c.lastResetKey = resetKey
            tv.string = text
            tv.undoManager?.removeAllActions()
            tv.setSelectedRange(NSRange(location: 0, length: 0))
            c.restyle()
            tv.scrollToBeginningOfDocument(nil)
            return
        }
        if tv.string != text { c.applyExternal(text) }
    }

    @MainActor
    final class Coordinator: NSObject, NSTextViewDelegate, NSLayoutManagerDelegate {
        var parent: MarkdownEditor
        weak var textView: MDTextView?
        var lastResetKey = ""
        private var caretLine = -1
        private var styling = false

        init(_ p: MarkdownEditor) { parent = p }

        // MARK: text sync

        func textDidChange(_ notification: Notification) {
            guard let tv = textView else { return }
            restyle()
            parent.text = tv.string
            maybeAutocomplete()
        }

        func textViewDidChangeSelection(_ notification: Notification) {
            guard !styling, let tv = textView else { return }
            let line = lineIndex(at: tv.selectedRange().location)
            if line != caretLine { restyle() }
        }

        /// Applies a server-side normalization (new ^ids, rewritten reminders) with a minimal replace that keeps the caret.
        func applyExternal(_ new: String) {
            guard let tv = textView, let storage = tv.textStorage else { return }
            let old = tv.string as NSString
            let nw = new as NSString
            var pre = 0
            let minLen = min(old.length, nw.length)
            while pre < minLen && old.character(at: pre) == nw.character(at: pre) { pre += 1 }
            var suf = 0
            while suf < minLen - pre && old.character(at: old.length - 1 - suf) == nw.character(at: nw.length - 1 - suf) { suf += 1 }
            let oldRange = NSRange(location: pre, length: old.length - pre - suf)
            let repl = nw.substring(with: NSRange(location: pre, length: nw.length - pre - suf))
            var sel = tv.selectedRange()
            let delta = (repl as NSString).length - oldRange.length
            storage.beginEditing()
            storage.replaceCharacters(in: oldRange, with: repl)
            storage.endEditing()
            if sel.location >= oldRange.location + oldRange.length { sel.location += delta }
            else if sel.location > oldRange.location { sel.location = oldRange.location }
            tv.setSelectedRange(NSRange(location: min(sel.location, nw.length), length: 0))
            restyle()
        }

        // MARK: styling

        func lineIndex(at loc: Int) -> Int {
            guard let s = textView?.string as NSString? else { return 0 }
            var count = 0
            var i = 0
            let end = min(loc, s.length)
            while i < end { if s.character(at: i) == 10 { count += 1 }; i += 1 }
            return count
        }

        func restyle() {
            guard let tv = textView, let storage = tv.textStorage else { return }
            styling = true
            defer { styling = false }
            let sel = tv.selectedRange()
            caretLine = lineIndex(at: sel.location)
            let caretRange = (tv.string as NSString).lineRange(for: NSRange(location: min(sel.location, (tv.string as NSString).length), length: sel.length))
            MDStyler.apply(storage, caretLines: caretRange)
            tv.typingAttributes = MDStyle.base
            tv.needsDisplay = true
        }

        // Hide glyphs for characters marked .mdHidden.
        nonisolated func layoutManager(_ layoutManager: NSLayoutManager, shouldGenerateGlyphs glyphs: UnsafePointer<CGGlyph>, properties props: UnsafePointer<NSLayoutManager.GlyphProperty>, characterIndexes charIndexes: UnsafePointer<Int>, font aFont: NSFont, forGlyphRange glyphRange: NSRange) -> Int {
            guard let storage = layoutManager.textStorage else { return 0 }
            var changed = false
            var newProps = [NSLayoutManager.GlyphProperty](repeating: [], count: glyphRange.length)
            for i in 0..<glyphRange.length {
                newProps[i] = props[i]
                let ci = charIndexes[i]
                if ci < storage.length, storage.attribute(.mdHidden, at: ci, effectiveRange: nil) != nil {
                    newProps[i] = .null
                    changed = true
                }
            }
            guard changed else { return 0 }
            newProps.withUnsafeBufferPointer { buf in
                layoutManager.setGlyphs(glyphs, properties: buf.baseAddress!, characterIndexes: charIndexes, font: aFont, forGlyphRange: glyphRange)
            }
            return glyphRange.length
        }

        // MARK: actions

        func toggleCheckbox(atChar ci: Int) {
            guard let tv = textView else { return }
            let s = tv.string as NSString
            let lr = s.lineRange(for: NSRange(location: ci, length: 0))
            let line = s.substring(with: lr)
            guard let r = line.range(of: #"\[[ xX]\]"#, options: .regularExpression) else { return }
            let ns = NSRange(r, in: line)
            let target = NSRange(location: lr.location + ns.location + 1, length: 1)
            let cur = s.substring(with: target)
            let rep = cur == " " ? "x" : " "
            if tv.shouldChangeText(in: target, replacementString: rep) {
                tv.textStorage?.replaceCharacters(in: target, with: rep)
                tv.didChangeText()
            }
        }

        func insertMarkdown(_ md: String) {
            guard let tv = textView else { return }
            let s = tv.string as NSString
            var sel = tv.selectedRange()
            var text = md
            let lr = s.lineRange(for: NSRange(location: sel.location, length: 0))
            let lineText = s.substring(with: lr).trimmingCharacters(in: .newlines)
            if !lineText.isEmpty { text = "\n" + text; sel = NSRange(location: lr.location + (s.substring(with: lr).hasSuffix("\n") ? lr.length - 1 : lr.length), length: 0) }
            text += "\n"
            if tv.shouldChangeText(in: sel, replacementString: text) {
                tv.textStorage?.replaceCharacters(in: sel, with: text)
                tv.didChangeText()
                tv.setSelectedRange(NSRange(location: sel.location + (text as NSString).length, length: 0))
            }
        }

        // MARK: autocomplete ([[ notes ]] and (@ dates))

        private var completing = false
        func maybeAutocomplete() {
            guard let tv = textView, !completing else { return }
            let loc = tv.selectedRange().location
            let s = tv.string as NSString
            guard loc >= 2 else { return }
            let two = s.substring(with: NSRange(location: loc - 2, length: 2))
            if two == "[[" || two == "(@" {
                completing = true
                DispatchQueue.main.async { tv.complete(nil); self.completing = false }
            }
        }

        func completionContext() -> (range: NSRange, kind: String, partial: String)? {
            guard let tv = textView else { return nil }
            let loc = tv.selectedRange().location
            let s = tv.string as NSString
            let lr = s.lineRange(for: NSRange(location: loc, length: 0))
            let before = s.substring(with: NSRange(location: lr.location, length: loc - lr.location))
            if let m = before.range(of: #"\[\[([^\]\[]*)$"#, options: .regularExpression) {
                let partial = String(before[m].dropFirst(2))
                return (NSRange(location: loc - (partial as NSString).length, length: (partial as NSString).length), "link", partial)
            }
            if let m = before.range(of: #"\(@([^)]*)$"#, options: .regularExpression) {
                let partial = String(before[m].dropFirst(2))
                return (NSRange(location: loc - (partial as NSString).length, length: (partial as NSString).length), "date", partial)
            }
            return nil
        }

        func completions(for kind: String, partial: String) -> [String] {
            let p = partial.lowercased()
            if kind == "link" {
                return parent.noteTitles().filter { p.isEmpty || $0.lowercased().contains(p) }.prefix(30).map { $0 + "]]" }
            }
            let presets = ["daqui 15 min", "daqui 1 h", "hoje 18:00", "amanhã 09:00", "amanhã 14:00", "seg 09:00", "sex 17:00"]
            return presets.filter { p.isEmpty || $0.hasPrefix(p) }.map { $0 + ")" }
        }

        // MARK: drop / paste

        func handleFiles(_ urls: [URL]) {
            Task { @MainActor in
                let mds = await parent.onDropFiles(urls)
                for md in mds { insertMarkdown(md) }
            }
        }
        func handleImage(_ data: Data) {
            Task { @MainActor in
                if let md = await parent.onPasteImage(data) { insertMarkdown(md) }
            }
        }
    }
}

// MARK: - Text view (keyboard behaviour, clicks, drop/paste)

final class MDTextView: NSTextView {
    weak var coordinator: MarkdownEditor.Coordinator?

    private static let listRE = try! NSRegularExpression(pattern: #"^(\s*)([-*+]|(\d+)([.)]))\s(\[[ xX]\]\s)?"#)

    private func currentLine() -> (range: NSRange, text: String) {
        let s = string as NSString
        let lr = s.lineRange(for: NSRange(location: selectedRange().location, length: 0))
        var text = s.substring(with: lr)
        if text.hasSuffix("\n") { text.removeLast() }
        return (lr, text)
    }

    private func replace(_ range: NSRange, with str: String, caret: Int? = nil) {
        guard shouldChangeText(in: range, replacementString: str) else { return }
        textStorage?.replaceCharacters(in: range, with: str)
        didChangeText()
        setSelectedRange(NSRange(location: caret ?? range.location + (str as NSString).length, length: 0))
    }

    override func insertNewline(_ sender: Any?) {
        let (lr, line) = currentLine()
        let ns = line as NSString
        guard let m = Self.listRE.firstMatch(in: line, range: NSRange(location: 0, length: ns.length)) else { return super.insertNewline(sender) }
        let prefix = ns.substring(with: m.range)
        let rest = ns.substring(from: m.range.length).replacingOccurrences(of: #"\s*\^[A-Za-z0-9-]+\s*$"#, with: "", options: .regularExpression)
        if rest.trimmingCharacters(in: .whitespaces).isEmpty {
            // Empty item: outdent if nested, else leave the list.
            let indent = ns.substring(with: m.range(at: 1))
            if !indent.isEmpty {
                let newIndent = indent.hasPrefix("\t") ? String(indent.dropFirst()) : String(indent.dropFirst(min(indent.count, 2)))
                replace(NSRange(location: lr.location, length: (indent as NSString).length), with: newIndent)
                return
            }
            replace(NSRange(location: lr.location, length: ns.length), with: "")
            return
        }
        let indent = ns.substring(with: m.range(at: 1))
        var marker = ns.substring(with: m.range(at: 2))
        if m.range(at: 3).location != NSNotFound, let n = Int(ns.substring(with: m.range(at: 3))) {
            marker = "\(n + 1)" + ns.substring(with: m.range(at: 4))
        }
        let task = m.range(at: 5).location != NSNotFound ? "[ ] " : ""
        _ = prefix
        insertText("\n\(indent)\(marker) \(task)", replacementRange: selectedRange())
    }

    override func insertTab(_ sender: Any?) {
        let (lr, line) = currentLine()
        if Self.listRE.firstMatch(in: line, range: NSRange(location: 0, length: (line as NSString).length)) != nil {
            let caret = selectedRange().location
            replace(NSRange(location: lr.location, length: 0), with: "\t", caret: caret + 1)
            return
        }
        super.insertTab(sender)
    }

    override func insertBacktab(_ sender: Any?) {
        let (lr, line) = currentLine()
        let caret = selectedRange().location
        if line.hasPrefix("\t") { replace(NSRange(location: lr.location, length: 1), with: "", caret: max(lr.location, caret - 1)); return }
        let spaces = line.prefix(while: { $0 == " " }).count
        if spaces > 0 { let n = min(spaces, 4); replace(NSRange(location: lr.location, length: n), with: "", caret: max(lr.location, caret - n)) }
    }

    override func keyDown(with event: NSEvent) {
        // ⌘↩ toggles / creates a checkbox on the current line.
        if event.modifierFlags.contains(.command), event.keyCode == 36 {
            let (lr, line) = currentLine()
            if line.range(of: #"^\s*([-*+]|\d+[.)])\s\[[ xX]\]"#, options: .regularExpression) != nil {
                coordinator?.toggleCheckbox(atChar: lr.location)
            } else if let r = line.range(of: #"^\s*[-*+]\s"#, options: .regularExpression) {
                let len = NSRange(r, in: line).length
                replace(NSRange(location: lr.location + len, length: 0), with: "[ ] ", caret: selectedRange().location + 4)
            } else {
                let indent = line.prefix(while: { $0 == " " || $0 == "\t" }).count
                replace(NSRange(location: lr.location + indent, length: 0), with: "- [ ] ", caret: selectedRange().location + 6)
            }
            return
        }
        super.keyDown(with: event)
    }

    override func mouseDown(with event: NSEvent) {
        let p = convert(event.locationInWindow, from: nil)
        if let lm = layoutManager, let tc = textContainer, let storage = textStorage, storage.length > 0 {
            let pt = NSPoint(x: p.x - textContainerOrigin.x, y: p.y - textContainerOrigin.y)
            var frac: CGFloat = 0
            let gi = lm.glyphIndex(for: pt, in: tc, fractionOfDistanceThroughGlyph: &frac)
            let ci = lm.characterIndexForGlyph(at: gi)
            if ci < storage.length {
                var eff = NSRange()
                if storage.attribute(.mdCheckbox, at: ci, effectiveRange: &eff) != nil {
                    let rect = lm.boundingRect(forGlyphRange: lm.glyphRange(forCharacterRange: eff, actualCharacterRange: nil), in: tc)
                    if rect.insetBy(dx: -4, dy: -2).contains(pt) { coordinator?.toggleCheckbox(atChar: ci); return }
                }
                if event.modifierFlags.contains(.command) || !isCaretLine(ci) {
                    if let target = storage.attribute(.mdWikilink, at: ci, effectiveRange: nil) as? String { coordinator?.parent.onOpenLink(target); return }
                    if let id = storage.attribute(.mdFile, at: ci, effectiveRange: nil) as? String { coordinator?.parent.onOpenFile(id); return }
                    if let url = storage.attribute(.link, at: ci, effectiveRange: nil) {
                        if let u = url as? URL { NSWorkspace.shared.open(u) } else if let s = url as? String, let u = URL(string: s) { NSWorkspace.shared.open(u) }
                        return
                    }
                }
            }
        }
        super.mouseDown(with: event)
    }

    private func isCaretLine(_ ci: Int) -> Bool {
        let s = string as NSString
        return NSLocationInRange(ci, s.lineRange(for: NSRange(location: selectedRange().location, length: 0)))
    }

    override func clicked(onLink link: Any, at charIndex: Int) {
        if let u = link as? URL { NSWorkspace.shared.open(u) }
    }

    // Completion popup for [[ and (@
    override var rangeForUserCompletion: NSRange {
        coordinator?.completionContext()?.range ?? super.rangeForUserCompletion
    }
    override func completions(forPartialWordRange charRange: NSRange, indexOfSelectedItem index: UnsafeMutablePointer<Int>) -> [String]? {
        guard let ctx = coordinator?.completionContext() else { return super.completions(forPartialWordRange: charRange, indexOfSelectedItem: index) }
        index.pointee = 0
        return coordinator?.completions(for: ctx.kind, partial: ctx.partial)
    }
    override func insertCompletion(_ word: String, forPartialWordRange charRange: NSRange, movement: Int, isFinal flag: Bool) {
        // Only commit on Return/Tab/click; while browsing, show without the closing token.
        if !flag {
            super.insertCompletion(String(word.dropLast(word.hasSuffix("]]") ? 2 : 1)), forPartialWordRange: charRange, movement: movement, isFinal: false)
            return
        }
        if movement == NSCancelTextMovement || movement == NSOtherTextMovement {
            super.insertCompletion(coordinator?.completionContext()?.partial ?? "", forPartialWordRange: charRange, movement: movement, isFinal: true)
            return
        }
        super.insertCompletion(word, forPartialWordRange: charRange, movement: movement, isFinal: true)
    }

    // Paste images / files as attachments.
    override func paste(_ sender: Any?) {
        let pb = NSPasteboard.general
        if let urls = pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL], !urls.isEmpty {
            coordinator?.handleFiles(urls); return
        }
        if pb.string(forType: .string) == nil, let img = NSImage(pasteboard: pb), let png = img.pngData() {
            coordinator?.handleImage(png); return
        }
        super.paste(sender)
    }

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        let pb = sender.draggingPasteboard
        if let urls = pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL], !urls.isEmpty {
            let p = convert(sender.draggingLocation, from: nil)
            let ci = characterIndexForInsertion(at: p)
            setSelectedRange(NSRange(location: ci, length: 0))
            coordinator?.handleFiles(urls)
            return true
        }
        return super.performDragOperation(sender)
    }
}

extension NSImage {
    func pngData() -> Data? {
        guard let tiff = tiffRepresentation, let rep = NSBitmapImageRep(data: tiff) else { return nil }
        return rep.representation(using: .png, properties: [:])
    }
}

// MARK: - Styles

enum MDStyle {
    static let body = NSFont.systemFont(ofSize: 15)
    static let mono = NSFont.monospacedSystemFont(ofSize: 13.5, weight: .regular)
    static var paragraph: NSParagraphStyle {
        let p = NSMutableParagraphStyle()
        p.lineSpacing = 4
        p.paragraphSpacing = 4
        return p
    }
    static var base: [NSAttributedString.Key: Any] {
        [.font: body, .foregroundColor: NSColor.labelColor, .paragraphStyle: paragraph]
    }
    static func heading(_ level: Int) -> NSFont {
        let sizes: [CGFloat] = [28, 23, 19, 17, 15, 14]
        return NSFont.systemFont(ofSize: sizes[min(level, 6) - 1], weight: level <= 2 ? .bold : .semibold)
    }
    static let marker = NSColor.tertiaryLabelColor
}

enum MDStyler {
    private static func re(_ p: String, _ o: NSRegularExpression.Options = []) -> NSRegularExpression { try! NSRegularExpression(pattern: p, options: o) }
    static let heading = re(#"^(#{1,6})\s+.*$"#, .anchorsMatchLines)
    static let task = re(#"^([ \t]*)([-*+]|\d+[.)])\s(\[([ xX])\])\s?(.*)$"#, .anchorsMatchLines)
    static let bullet = re(#"^([ \t]*)([-*+])\s(?!\[[ xX]\])"#, .anchorsMatchLines)
    static let ordered = re(#"^([ \t]*)(\d+[.)])\s"#, .anchorsMatchLines)
    static let quote = re(#"^(>\s?)(.*)$"#, .anchorsMatchLines)
    static let hr = re(#"^(-{3,}|\*{3,})\s*$"#, .anchorsMatchLines)
    static let fence = re(#"^(```|~~~).*$"#, .anchorsMatchLines)
    static let bold = re(#"(\*\*|__)(?=\S)(.+?)(?<=\S)\1"#)
    static let italic = re(#"(?<![*\w])([*_])(?=\S)(.+?)(?<=\S)\1(?![*\w])"#)
    static let strike = re(#"(~~)(?=\S)(.+?)(?<=\S)~~"#)
    static let code = re(#"(`)([^`\n]+)`"#)
    static let image = re(#"^\s*!\[([^\]]*)\]\((attachment:)?([^)\s]+)\)\s*$"#, .anchorsMatchLines)
    static let embed = re(#"^\s*!\[\[([^\]|#^]+)(?:[^\]]*)\]\]\s*$"#, .anchorsMatchLines)
    static let link = re(#"(?<!!)\[([^\]]+)\]\(([^)\s]+)\)"#)
    static let wikilink = re(#"(?<!!)\[\[([^\]|#^]+)((?:[#^][^\]|]*)?)(\|([^\]]*))?\]\]"#)
    static let tag = re(#"(?<=^|\s)#[\p{L}\p{N}_/-]+"#)
    static let blockId = re(#"\s\^[A-Za-z0-9-]+\s*$"#, .anchorsMatchLines)
    static let remind = re(#"\(@[^)]+\)"#)
    static let due = re(#"📅\s*\d{4}-\d{2}-\d{2}"#)
    static let doneDate = re(#"✅\s*\d{4}-\d{2}-\d{2}"#)
    static let repeatRe = re(#"🔁\s*every\s+\w+"#)
    static let url = re(#"https?://[^\s)>\]]+"#)

    static func apply(_ s: NSTextStorage, caretLines: NSRange) {
        let str = s.string as NSString
        let full = NSRange(location: 0, length: str.length)
        s.beginEditing()
        s.setAttributes(MDStyle.base, range: full)

        func onCaret(_ r: NSRange) -> Bool { NSIntersectionRange(r, caretLines).length > 0 || (caretLines.length == 0 && NSLocationInRange(caretLines.location, r)) || r.location == caretLines.location }
        func hide(_ r: NSRange, line: NSRange) {
            if onCaret(line) { s.addAttribute(.foregroundColor, value: MDStyle.marker, range: r) }
            else { s.addAttribute(.mdHidden, value: true, range: r) }
        }
        func lineOf(_ r: NSRange) -> NSRange { str.lineRange(for: NSRange(location: r.location, length: 0)) }

        // Fenced code blocks first; everything inside is left alone.
        var codeRanges: [NSRange] = []
        var openFence: NSRange?
        for m in fence.matches(in: s.string, range: full) {
            if let o = openFence {
                let r = NSRange(location: o.location, length: NSMaxRange(m.range) - o.location)
                codeRanges.append(r); openFence = nil
            } else { openFence = m.range }
        }
        if let o = openFence { codeRanges.append(NSRange(location: o.location, length: str.length - o.location)) }
        for r in codeRanges {
            s.addAttributes([.font: MDStyle.mono, .mdCodeBlock: true, .foregroundColor: NSColor.labelColor], range: r)
        }
        func inCode(_ r: NSRange) -> Bool { codeRanges.contains { NSIntersectionRange($0, r).length > 0 } }
        func each(_ re: NSRegularExpression, _ body: (NSTextCheckingResult) -> Void) {
            for m in re.matches(in: s.string, range: full) where !inCode(m.range) { body(m) }
        }

        each(heading) { m in
            let level = m.range(at: 1).length
            s.addAttribute(.font, value: MDStyle.heading(level), range: m.range)
            let p = NSMutableParagraphStyle(); p.lineSpacing = 4; p.paragraphSpacingBefore = level <= 2 ? 10 : 6; p.paragraphSpacing = 6
            s.addAttribute(.paragraphStyle, value: p, range: m.range)
            hide(NSRange(location: m.range(at: 1).location, length: m.range(at: 1).length + 1), line: m.range)
        }
        each(quote) { m in
            s.addAttributes([.foregroundColor: NSColor.secondaryLabelColor, .font: NSFontManager.shared.convert(MDStyle.body, toHaveTrait: .italicFontMask)], range: m.range(at: 2))
            s.addAttribute(.foregroundColor, value: NSColor.tertiaryLabelColor, range: m.range(at: 1))
            let p = NSMutableParagraphStyle(); p.lineSpacing = 4; p.headIndent = 14; p.firstLineHeadIndent = 0
            s.addAttribute(.paragraphStyle, value: p, range: m.range)
        }
        each(hr) { m in s.addAttribute(.foregroundColor, value: NSColor.separatorColor, range: m.range) }
        each(bullet) { m in
            s.addAttributes([.foregroundColor: NSColor.clear, .mdBullet: true], range: m.range(at: 2))
        }
        each(ordered) { m in s.addAttribute(.foregroundColor, value: NSColor.secondaryLabelColor, range: m.range(at: 2)) }
        each(task) { m in
            let done = str.substring(with: m.range(at: 4)) != " "
            // "- " and "[ ]" become transparent; the checkbox is drawn over "[ ]".
            s.addAttribute(.foregroundColor, value: NSColor.clear, range: m.range(at: 2))
            s.addAttributes([.foregroundColor: NSColor.clear, .mdCheckbox: done], range: m.range(at: 3))
            if done {
                s.addAttributes([.strikethroughStyle: NSUnderlineStyle.single.rawValue, .foregroundColor: NSColor.secondaryLabelColor], range: m.range(at: 5))
            }
            let line = lineOf(m.range)
            let indent = m.range(at: 1).length
            let p = NSMutableParagraphStyle(); p.lineSpacing = 4; p.paragraphSpacing = 3
            _ = indent
            s.addAttribute(.paragraphStyle, value: p, range: line)
        }

        each(bold) { m in
            let f = (s.attribute(.font, at: m.range(at: 2).location, effectiveRange: nil) as? NSFont) ?? MDStyle.body
            s.addAttribute(.font, value: NSFontManager.shared.convert(f, toHaveTrait: .boldFontMask), range: m.range(at: 2))
            let l = lineOf(m.range)
            hide(m.range(at: 1), line: l)
            hide(NSRange(location: NSMaxRange(m.range) - m.range(at: 1).length, length: m.range(at: 1).length), line: l)
        }
        each(italic) { m in
            let f = (s.attribute(.font, at: m.range(at: 2).location, effectiveRange: nil) as? NSFont) ?? MDStyle.body
            s.addAttribute(.font, value: NSFontManager.shared.convert(f, toHaveTrait: .italicFontMask), range: m.range(at: 2))
            let l = lineOf(m.range)
            hide(m.range(at: 1), line: l)
            hide(NSRange(location: NSMaxRange(m.range) - 1, length: 1), line: l)
        }
        each(strike) { m in
            s.addAttribute(.strikethroughStyle, value: NSUnderlineStyle.single.rawValue, range: m.range(at: 2))
            let l = lineOf(m.range)
            hide(m.range(at: 1), line: l)
            hide(NSRange(location: NSMaxRange(m.range) - 2, length: 2), line: l)
        }
        each(code) { m in
            s.addAttributes([.font: MDStyle.mono, .backgroundColor: NSColor.quaternaryLabelColor.withAlphaComponent(0.25), .foregroundColor: NSColor.systemPink], range: m.range(at: 2))
            let l = lineOf(m.range)
            hide(m.range(at: 1), line: l)
            hide(NSRange(location: NSMaxRange(m.range) - 1, length: 1), line: l)
        }
        each(url) { m in
            s.addAttributes([.link: str.substring(with: m.range), .foregroundColor: NSColor.linkColor], range: m.range)
        }
        each(link) { m in
            let l = lineOf(m.range)
            s.addAttributes([.link: str.substring(with: m.range(at: 2)), .foregroundColor: NSColor.linkColor, .underlineStyle: NSUnderlineStyle.single.rawValue], range: m.range(at: 1))
            hide(NSRange(location: m.range.location, length: 1), line: l)
            hide(NSRange(location: NSMaxRange(m.range(at: 1)), length: NSMaxRange(m.range) - NSMaxRange(m.range(at: 1))), line: l)
        }
        each(wikilink) { m in
            let l = lineOf(m.range)
            let target = str.substring(with: m.range(at: 1))
            let shown = m.range(at: 4).location != NSNotFound ? m.range(at: 4) : m.range(at: 1)
            s.addAttributes([.mdWikilink: target, .foregroundColor: NSColor.controlAccentColor], range: m.range)
            s.addAttribute(.underlineStyle, value: NSUnderlineStyle.single.rawValue, range: shown)
            if !onCaret(l) {
                // Hide everything except the displayed text.
                s.addAttribute(.mdHidden, value: true, range: NSRange(location: m.range.location, length: shown.location - m.range.location))
                s.addAttribute(.mdHidden, value: true, range: NSRange(location: NSMaxRange(shown), length: NSMaxRange(m.range) - NSMaxRange(shown)))
            } else {
                s.addAttribute(.foregroundColor, value: MDStyle.marker, range: NSRange(location: m.range.location, length: 2))
                s.addAttribute(.foregroundColor, value: MDStyle.marker, range: NSRange(location: NSMaxRange(m.range) - 2, length: 2))
            }
        }
        each(tag) { m in s.addAttributes([.foregroundColor: NSColor.controlAccentColor, .backgroundColor: NSColor.controlAccentColor.withAlphaComponent(0.1)], range: m.range) }
        each(remind) { m in s.addAttributes([.foregroundColor: NSColor.systemOrange, .mdChip: NSColor.systemOrange], range: m.range) }
        each(due) { m in s.addAttributes([.foregroundColor: NSColor.systemBlue, .mdChip: NSColor.systemBlue], range: m.range) }
        each(repeatRe) { m in s.addAttribute(.foregroundColor, value: NSColor.systemPurple, range: m.range) }
        each(doneDate) { m in s.addAttributes([.foregroundColor: NSColor.tertiaryLabelColor, .font: NSFont.systemFont(ofSize: 11)], range: m.range) }
        each(blockId) { m in s.addAttribute(.mdHidden, value: true, range: m.range) }

        // Images / embeds: drawn under the line when the caret is elsewhere.
        each(image) { m in
            let l = lineOf(m.range)
            let target = str.substring(with: m.range(at: 3))
            let isAttachment = m.range(at: 2).location != NSNotFound
            if !onCaret(l) {
                s.addAttribute(.mdImage, value: isAttachment ? "att:" + target : "url:" + target, range: m.range)
                s.addAttribute(.foregroundColor, value: NSColor.tertiaryLabelColor, range: m.range)
                s.addAttribute(.font, value: NSFont.systemFont(ofSize: 11), range: m.range)
                let p = NSMutableParagraphStyle(); p.paragraphSpacing = 0
                p.paragraphSpacing = MDLayoutManager.imageHeight + 10
                s.addAttribute(.paragraphStyle, value: p, range: l)
            } else {
                s.addAttribute(.foregroundColor, value: NSColor.secondaryLabelColor, range: m.range)
            }
        }
        each(embed) { m in
            let l = lineOf(m.range)
            let title = str.substring(with: m.range(at: 1))
            s.addAttributes([.mdWikilink: title, .foregroundColor: NSColor.controlAccentColor], range: m.range)
            if !onCaret(l) {
                s.addAttribute(.mdImage, value: "embed:" + title, range: m.range)
                s.addAttribute(.font, value: NSFont.systemFont(ofSize: 11), range: m.range)
                let p = NSMutableParagraphStyle(); p.paragraphSpacing = MDLayoutManager.imageHeight + 10
                s.addAttribute(.paragraphStyle, value: p, range: l)
            }
        }
        // File links: [nome.pdf](attachment:att_x) (non-image attachments).
        let fileLink = re(#"(?<!!)\[([^\]]+)\]\(attachment:([^)\s]+)\)"#)
        each(fileLink) { m in
            let id = str.substring(with: m.range(at: 2))
            s.addAttributes([.mdFile: id, .foregroundColor: NSColor.controlAccentColor, .mdChip: NSColor.controlAccentColor], range: m.range)
            s.removeAttribute(.link, range: m.range)
            s.removeAttribute(.underlineStyle, range: m.range)
        }
        s.endEditing()
    }
}

// MARK: - Layout manager: draws checkboxes, bullets, chips, code backgrounds and images

final class MDLayoutManager: NSLayoutManager {
    static let imageHeight: CGFloat = 180
    var imageFor: (String) -> NSImage? = { _ in nil }

    override func drawBackground(forGlyphRange glyphsToShow: NSRange, at origin: NSPoint) {
        super.drawBackground(forGlyphRange: glyphsToShow, at: origin)
        guard let storage = textStorage, let tc = textContainers.first else { return }
        let charRange = characterRange(forGlyphRange: glyphsToShow, actualGlyphRange: nil)

        // Code blocks: one rounded background per block.
        storage.enumerateAttribute(.mdCodeBlock, in: charRange) { v, r, _ in
            guard v != nil else { return }
            let g = glyphRange(forCharacterRange: r, actualCharacterRange: nil)
            var rect = boundingRect(forGlyphRange: g, in: tc)
            rect.origin.x = 0; rect.size.width = tc.size.width
            rect = rect.offsetBy(dx: origin.x, dy: origin.y).insetBy(dx: 4, dy: -4)
            NSColor.quaternaryLabelColor.withAlphaComponent(0.18).setFill()
            NSBezierPath(roundedRect: rect, xRadius: 6, yRadius: 6).fill()
        }
        // Chips (reminder / due / file).
        storage.enumerateAttribute(.mdChip, in: charRange) { v, r, _ in
            guard let color = v as? NSColor else { return }
            let g = glyphRange(forCharacterRange: r, actualCharacterRange: nil)
            enumerateEnclosingRects(forGlyphRange: g, withinSelectedGlyphRange: NSRange(location: NSNotFound, length: 0), in: tc) { rect, _ in
                let rr = rect.offsetBy(dx: origin.x, dy: origin.y).insetBy(dx: -3, dy: 1)
                color.withAlphaComponent(0.12).setFill()
                NSBezierPath(roundedRect: rr, xRadius: rr.height / 2, yRadius: rr.height / 2).fill()
            }
        }
    }

    override func drawGlyphs(forGlyphRange glyphsToShow: NSRange, at origin: NSPoint) {
        super.drawGlyphs(forGlyphRange: glyphsToShow, at: origin)
        guard let storage = textStorage, let tc = textContainers.first else { return }
        let charRange = characterRange(forGlyphRange: glyphsToShow, actualGlyphRange: nil)

        storage.enumerateAttribute(.mdCheckbox, in: charRange) { v, r, _ in
            guard let done = v as? Bool else { return }
            let g = glyphRange(forCharacterRange: r, actualCharacterRange: nil)
            let rect = boundingRect(forGlyphRange: g, in: tc).offsetBy(dx: origin.x, dy: origin.y)
            let font = (storage.attribute(.font, at: r.location, effectiveRange: nil) as? NSFont) ?? MDStyle.body
            let size: CGFloat = 15
            let lineFrag = lineFragmentRect(forGlyphAt: g.location, effectiveRange: nil).offsetBy(dx: origin.x, dy: origin.y)
            let baseline = lineFrag.minY + (typesetter.baselineOffset(in: self, glyphIndex: g.location))
            let y = baseline - font.capHeight / 2 - size / 2 - font.descender * 0 - 0.5
            let box = NSRect(x: rect.midX - size / 2, y: lineFrag.minY + (lineFrag.height - (MDStyle.paragraph.lineSpacing)) / 2 - size / 2, width: size, height: size)
            _ = y
            let path = NSBezierPath(roundedRect: box, xRadius: 4, yRadius: 4)
            if done {
                NSColor.controlAccentColor.setFill(); path.fill()
                let check = NSBezierPath()
                check.move(to: NSPoint(x: box.minX + 3.8, y: box.midY + 0.2))
                check.line(to: NSPoint(x: box.minX + 6.5, y: box.maxY - 3.8))
                check.line(to: NSPoint(x: box.maxX - 3.5, y: box.minY + 4))
                check.lineWidth = 2; check.lineCapStyle = .round; check.lineJoinStyle = .round
                NSColor.white.setStroke(); check.stroke()
            } else {
                NSColor.secondaryLabelColor.setStroke(); path.lineWidth = 1.4; path.stroke()
            }
        }
        storage.enumerateAttribute(.mdBullet, in: charRange) { v, r, _ in
            guard v != nil else { return }
            let g = glyphRange(forCharacterRange: r, actualCharacterRange: nil)
            let rect = boundingRect(forGlyphRange: g, in: tc).offsetBy(dx: origin.x, dy: origin.y)
            let lineFrag = lineFragmentRect(forGlyphAt: g.location, effectiveRange: nil).offsetBy(dx: origin.x, dy: origin.y)
            let d: CGFloat = 5.5
            let dot = NSRect(x: rect.midX - d / 2, y: lineFrag.minY + (lineFrag.height - MDStyle.paragraph.lineSpacing) / 2 - d / 2, width: d, height: d)
            NSColor.secondaryLabelColor.setFill()
            NSBezierPath(ovalIn: dot).fill()
        }
        storage.enumerateAttribute(.mdImage, in: charRange) { v, r, _ in
            guard let key = v as? String else { return }
            let g = glyphRange(forCharacterRange: r, actualCharacterRange: nil)
            let lineFrag = lineFragmentUsedRect(forGlyphAt: g.location, effectiveRange: nil).offsetBy(dx: origin.x, dy: origin.y)
            let area = NSRect(x: origin.x + 0, y: lineFrag.maxY + 4, width: min(tc.size.width - 8, 560), height: Self.imageHeight)
            if let img = imageFor(key), img.size.width > 0 {
                let scale = min(area.width / img.size.width, area.height / img.size.height, 1)
                let sz = NSSize(width: img.size.width * scale, height: img.size.height * scale)
                let dst = NSRect(x: area.minX + 4, y: area.minY, width: sz.width, height: sz.height)
                NSGraphicsContext.saveGraphicsState()
                NSBezierPath(roundedRect: dst, xRadius: 8, yRadius: 8).addClip()
                img.draw(in: dst, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
                NSGraphicsContext.restoreGraphicsState()
            } else {
                let ph = NSRect(x: area.minX + 4, y: area.minY, width: 220, height: 60)
                NSColor.quaternaryLabelColor.withAlphaComponent(0.2).setFill()
                NSBezierPath(roundedRect: ph, xRadius: 8, yRadius: 8).fill()
                let label = key.hasPrefix("embed:") ? "✎ " + key.dropFirst(6) : "Imagem não encontrada"
                (label as NSString).draw(at: NSPoint(x: ph.minX + 12, y: ph.midY - 8), withAttributes: [.font: NSFont.systemFont(ofSize: 12), .foregroundColor: NSColor.secondaryLabelColor])
            }
        }
    }
}
