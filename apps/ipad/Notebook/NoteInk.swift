import Foundation
import Vision

/// Whether the hand is at rest. While it writes no handwriting is read, and what is being read stops with the first touch of the pencil.
final class InkRest: @unchecked Sendable {
    static let device = InkRest()
    /// The next stroke often follows at once. Before this, in seconds, also what the person waits for is not read.
    private static let betweenStrokes = 2.0

    private let lock = NSLock()
    private var down = false, away = false, count = 0
    /// When the pencil was last on the glass, where it also presses buttons, and when something was last written.
    private var touched = -Double.infinity, wrote = -Double.infinity
    private weak var request: VNRequest?

    /// The pencil comes down, or leaves the glass. This is told where it is seen first, on the main thread.
    func pencil(_ down: Bool) { change { self.down = down; touched = $0 } }
    /// A stroke was written, also with a finger, or something else was changed in a note.
    func written() { change { wrote = $0 } }
    /// The app goes behind, where it may not work, or is in front again.
    func away(_ away: Bool) { change { _ in self.away = away } }

    private func change(_ change: (Double) -> Void) {
        let request = lock.withLock {
            change(ProcessInfo.processInfo.systemUptime)
            count += 1
            return self.request
        }
        request?.cancel()
    }
    /// It is another number after anything of this.
    var changes: Int { lock.withLock { count } }

    /// How long it still takes until the hand has rested for so many seconds. `nil`: it has.
    func left(_ wait: Double) -> Double? {
        lock.withLock {
            if down || away { return wait }
            let left = max(touched + wait, wrote + max(wait, Self.betweenStrokes)) - ProcessInfo.processInfo.systemUptime
            return left > 0 ? left : nil
        }
    }

    /// From now on this stops as soon as the hand does something. A request which is cancelled before it has begun runs all the same:
    /// it asks once more when it has.
    func stops(_ request: VNRecognizeTextRequest) {
        request.progressHandler = { [weak self] request, _, _ in
            guard let self else { return }
            if self.lock.withLock({ self.down || self.away }) { request.cancel() }
        }
        lock.withLock { self.request = request }
    }
}

/// What is written by hand in the notes, in letters, for the search. The iPad reads it by itself (`Handwriting.swift`), one picture at
/// a time, and only while the hand rests: the notes of the library while that is on the screen, and a note which was written in a while
/// after its last stroke. What the person waits for comes first.
///
/// What was read is kept for each part of the writing (`NoteCache`): of a note which changed only the parts which changed are read again.
/// Of the shared materials nothing is kept.
actor NoteInk {
    static let device = NoteInk(
        folder: FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("NoteInk", isDirectory: true),
        texts: .device, rest: .device)

    /// A note of the library.
    struct Note: Sendable {
        let key: String
        let file: URL
        /// When its file was changed last.
        var modified = 0.0
        /// What is on the screen instead, where it is open. Its file may not have that yet.
        var open: Data?
    }
    /// How long the hand has rested before something is read, in seconds.
    private enum Wait: Double {
        /// The person waits for it, in a search.
        case search = 0.3
        case library = 1
        /// A note is in front: it was written in just now, and more may come.
        case note = 5
    }
    typealias Look = @Sendable (_ parts: [InkPart], _ quietly: Bool, _ rest: InkRest) throws -> [ReadInk]

    private let texts: NoteTexts, rest: InkRest, look: Look, tired: @Sendable () -> Bool
    private let queue = DispatchQueue(label: "sigma.handwriting")
    private let folder: URL
    private lazy var cache = NoteCache(folder: folder, version: "\(InkReader.version)-\(VNRecognizeTextRequest.currentRevision)")
    /// The parts of the shared materials, for as long as the app runs and the account stays.
    private var shared = [String: ReadInk]()
    private var told: @Sendable (_ names: [String], _ left: Int) -> Void = { _, _ in }

    /// `look` reads some parts, and stops when the hand does something. `tired`: the battery or the heat allow only what the person waits for.
    init(folder: URL, texts: NoteTexts, rest: InkRest, tired: @escaping @Sendable () -> Bool = {
        ProcessInfo.processInfo.isLowPowerModeEnabled || ProcessInfo.processInfo.thermalState.rawValue >= ProcessInfo.ThermalState.serious.rawValue
    }, look: @escaping Look = { parts, quietly, rest in try InkReader.read(parts, quietly: quietly, begin: rest.stops) }) {
        self.folder = folder
        self.texts = texts
        self.rest = rest
        self.tired = tired
        self.look = look
    }
    /// Told whenever a note has been read: its name, and how many are left.
    func follow(_ told: @escaping @Sendable (_ names: [String], _ left: Int) -> Void) { self.told = told }

    // MARK: What there is to read

    private struct Sheet { let page: Int?; let strokes: Int; let parts: [InkPart] }
    private final class Job {
        var key: String?
        /// `nil`: the page has asked for some sheets, and waits for them (`done`).
        let note: Note?
        var done: CheckedContinuation<[ReadInk?], Never>?
        /// `nil`: the note was not opened yet.
        var sheets: [Sheet]?
        var known = [String: ReadInk](), missing = [[InkPart]]()
        /// Something could not be read, or the note is gone.
        var failed = false, gone = false
        init(key: String?, note: Note? = nil) { self.key = key; self.note = note }
    }
    /// The page comes first, and then the notes in the order in which they were asked for.
    private var jobs = [Job]()
    private var worker: Task<Void, Never>?, pause: Task<Void, Never>?
    /// It may have left `jobs` while it is being read.
    private var running: Job?
    /// The library is on the screen, and someone searches through it.
    private var shown = false, searching = false
    /// Vision has read something since the app was started. Until then nothing is read quietly: the very first time, and after an update
    /// of iPadOS, Vision prepares its models. Quietly that takes three times as long, and a search which begins meanwhile waits for it.
    private var prepared = false
    private func wait(for job: Job) -> Wait { job.note == nil || searching ? .search : shown ? .library : .note }

    /// The notes of the library, which is on the screen. Those which have changed are read one after the other, the newest first. How many they are.
    func read(_ library: [Note]) async -> Int {
        shown = true
        let version = await texts.version
        guard shown else { return 0 }
        let changed = library.filter { stamp($0.key) != Self.stamp($0, version) }.sorted { $0.modified > $1.modified }
        drop { _ in true }
        jobs += changed.map { Job(key: $0.key, note: $0) }
        work()
        return changed.count
    }
    /// A search waits for all of them, or does not any more.
    func search(_ on: Bool) {
        searching = on
        pause?.cancel()
    }
    /// The library has left the screen. Only an open note is still read, when it was written in.
    func leave() {
        (shown, searching) = (false, false)
        drop { $0.note?.open == nil }
    }
    /// An open note was written in.
    func changed(_ note: Note) {
        drop { $0.key == note.key }
        jobs.append(Job(key: note.key, note: note))
        work()
    }
    private func drop(_ goes: (Job) -> Bool) {
        jobs.removeAll { $0.note != nil && goes($0) }
        pause?.cancel()
    }

    /// What stands on some sheets, as the page has them: of a note, or of a shared material, which has no key. `writing` is what
    /// `handwriting.ts` makes. `waits`: what was not read before is read now. Otherwise such a sheet has no answer.
    func words(of writing: String, in key: String?, waits: Bool) async -> [ReadInk?] {
        guard let writing = Self.read(writing) else { return [] }
        let job = Job(key: key)
        take(writing, for: job)
        guard waits, !job.missing.isEmpty else { return words(of: job) }
        return await withCheckedContinuation { done in
            job.done = done
            jobs.insert(job, at: jobs.firstIndex { $0.note != nil } ?? jobs.count)
            pause?.cancel()
            work()
        }
    }
    func forgetShared() { shared = [:] }

    // MARK: Reading it

    private func work() {
        guard worker == nil, !jobs.isEmpty else { return }
        worker = Task(priority: .utility) {
            while let job = jobs.first {
                running = job
                // Taken before it is asked whether the hand rests: what it does after that stops the reading, which is then no failure.
                let changes = rest.changes
                if let left = rest.left(wait(for: job).rawValue) { await sleep(left) }
                else if wait(for: job) != .search, tired() { await sleep(60) }
                else if job.sheets == nil { await open(job) }
                else { await readNext(of: job, since: changes) }
            }
            running = nil
            worker = nil
        }
    }
    /// It ends early when there is something else to do.
    private func sleep(_ seconds: Double) async {
        let pause = Task { _ = try? await Task.sleep(for: .seconds(seconds)) }
        self.pause = pause
        await pause.value
    }
    private func open(_ job: Job) async {
        guard let note = job.note else { return }
        let writing = if let open = note.open { await texts.ink(in: open) } else { await texts.ink(of: note.file) }
        if let writing = writing.flatMap(Self.read) { take(writing, for: job) }
        // Without an answer its file is gone, or is not on this iPad any more.
        if job.missing.isEmpty { await end(job) }
    }
    private func take(_ writing: [Handwriting], for job: Job) {
        let sheets = writing.map { Sheet(page: $0.page, strokes: $0.strokes.count, parts: InkParts.cut($0.strokes)) }
        job.known = job.key.map { kept($0).parts } ?? shared
        var known = Set(job.known.keys)
        job.missing = InkReader.pictures(sheets.flatMap(\.parts).filter { known.insert($0.name).inserted })
        job.sheets = sheets
    }
    private func readNext(of job: Job, since changes: Int) async {
        let parts = job.missing[0], quietly = prepared && wait(for: job) != .search, look = look, rest = rest
        let read = await withCheckedContinuation { done in
            queue.async(qos: quietly ? .background : .utility, flags: .enforceQoS) {
                done.resume(returning: autoreleasepool { try? look(parts, quietly, rest) })
            }
        }
        if let read {
            prepared = true
            for (part, words) in zip(parts, read) { job.known[part.name] = words }
            keep(job)
        } else if rest.changes != changes {
            // The hand has done something. This is read again when it rests.
            return
        } else { job.failed = true }
        job.missing.removeFirst()
        if job.missing.isEmpty { await end(job) }
    }
    private func end(_ job: Job) async {
        let version = await texts.version
        jobs.removeAll { $0 === job }
        if job.note != nil { keep(job, version: version) }
        job.done?.resume(returning: words(of: job))
        if job.note != nil, let key = job.key { told([NoteCache.name(for: key)], jobs.filter { $0.note != nil }.count) }
    }
    private func words(of job: Job) -> [ReadInk?] {
        (job.sheets ?? []).map { sheet in
            let read = sheet.parts.map { job.known[$0.name] ?? (job.failed ? ReadInk() : nil) }
            return read.contains { $0 == nil } ? nil : InkParts.together(sheet.parts, read.compactMap { $0 }, strokes: sheet.strokes)
        }
    }
    private static func read(_ writing: String) -> [Handwriting]? { try? JSONDecoder().decode([Handwriting].self, from: Data(writing.utf8)) }

    // MARK: What is kept

    /// `stamp`: which state of the note its words are of. It is empty while not all of them were read.
    /// `words`: a line for each sheet, with its page and a tab before its text. The page looks through them as they are.
    private struct Kept { var stamp = "", words = "", parts = [String: ReadInk]() }

    private static func stamp(_ note: Note, _ version: String) -> String { (note.open.map(NoteCache.hex) ?? String(note.modified)) + " " + version }

    private func sections(_ name: String) -> [Data] { cache.read(name)?.note.split(separator: 0, maxSplits: 2, omittingEmptySubsequences: false) ?? [] }
    private func stamp(_ key: String) -> String { sections(NoteCache.name(for: key)).first.map { String(decoding: $0, as: UTF8.self) } ?? "" }
    private func kept(_ key: String) -> Kept {
        let sections = sections(NoteCache.name(for: key))
        guard sections.count == 3 else { return Kept() }
        return Kept(stamp: String(decoding: sections[0], as: UTF8.self), words: String(decoding: sections[1], as: UTF8.self),
                    parts: (try? JSONDecoder().decode([String: ReadInk].self, from: sections[2])) ?? [:])
    }
    /// `version`: the note was gone through to its end by this version of the script.
    private func keep(_ job: Job, version: String? = nil) {
        guard let sheets = job.sheets, !job.gone else { return }
        guard let key = job.key else { shared.merge(job.known) { $1 }; return }
        var kept = kept(key)
        if let note = job.note {
            let parts = sheets.flatMap(\.parts)
            kept.stamp = version.flatMap { job.failed ? nil : Self.stamp(note, $0) } ?? ""
            kept.words = sheets.map { sheet in
                let words = InkParts.together(sheet.parts, sheet.parts.map { job.known[$0.name] ?? ReadInk() }, strokes: sheet.strokes)
                return "\n\(sheet.page.map(String.init) ?? "")\t\(words.text)"
            }.joined()
            kept.parts = Dictionary(parts.compactMap { part in job.known[part.name].map { (part.name, $0) } }) { $1 }
        } else {
            // Only some of its sheets were asked for.
            kept.parts.merge(job.known) { $1 }
        }
        guard let parts = try? JSONEncoder().encode(kept.parts) else { return }
        cache.write(Data("\(kept.stamp)\0\(kept.words)\0".utf8) + parts, for: key)
    }

    /// The words of these notes as they were read last, for the search of the library (`body-search.ts`).
    func kept(_ names: [String]) -> [String: String] {
        names.reduce(into: [:]) { if let words = sections($1).dropFirst().first, !words.isEmpty { $0[$1] = String(decoding: words, as: UTF8.self) } }
    }
    func keep(only names: Set<String>) { cache.keep(only: names) }
    func forget(_ key: String) {
        for job in under(key) { job.gone = true }
        drop(\.gone)
        cache.forget(key)
    }
    func move(_ old: String, to new: String) {
        for job in under(old) { job.key = new + job.key!.dropFirst(old.count) }
        cache.move(old, to: new)
    }
    /// What is being read of a note, or of the notes in a folder.
    private func under(_ key: String) -> [Job] {
        (jobs + [running].compactMap { job in jobs.contains { $0 === job } ? nil : job }).filter { $0.key == key || $0.key?.hasPrefix(key + "/") == true }
    }
}
