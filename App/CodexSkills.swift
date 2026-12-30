import Foundation

struct SkillIssue: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

/// Installs two user skills from the signed app, without invoking Codex,
/// Python or a network service. Editing never depends on these files.
struct CodexSkills: Sendable {
    static var current: Self {
        Self(home: FileManager.default.homeDirectoryForCurrentUser,
             resources: (Bundle.main.resourceURL ?? Bundle.main.bundleURL).appendingPathComponent("SunPigCodex"))
    }

    enum Skill: String, CaseIterable, Codable, Sendable {
        case markdown = "sunpig-markdown"
        case graphics = "sunpig-graphics"

        fileprivate var folders: [(String, String)] {
            [
                ("agents", "openai.yaml"),
                ("references", self == .markdown ? "syntax.md" : "recipe.md"),
                ("scripts", self == .markdown ? "sunpig_markdown.py" : "sunpig_graphics.py")
            ]
        }

        fileprivate func files(in folder: SkillFolder, installed: Bool) throws -> [String: Data] {
            var names: Set<String> = ["SKILL.md", "agents", "references", "scripts"]
            if installed { names.insert(Receipt.filename) }
            try folder.checkNames(names)
            var data = ["SKILL.md": try folder.read("SKILL.md")]
            for (group, file) in folders {
                let sub = try folder.require(group)
                try sub.checkNames([file])
                data[group + "/" + file] = try sub.read(file)
            }
            return data
        }
    }

    // Keep the original bytes in a single non-discoverable binary receipt.
    // There are only four small text files per skill. A new version of the
    // app can check for local edits even when the old bundle is gone.
    fileprivate struct Receipt: Codable, Sendable, Equatable {
        static let filename = ".sunpig-install.plist"
        let owner: String
        let skill: Skill
        let version: String
        let files: [String: Data]

        init(_ skill: Skill, version: String, files: [String: Data]) {
            owner = "app.sunpig.markdown.skills.v1"
            self.skill = skill
            self.version = version
            self.files = files
        }

        func stage(in root: SkillFolder) throws {
            let folder = try root.create(skill.rawValue, exclusive: true)
            do {
                func bytes(_ path: String) throws -> Data {
                    guard let data = files[path] else { throw SkillIssue("技能资源不完整。") }
                    return data
                }
                try folder.write("SKILL.md", bytes("SKILL.md"))
                for (group, file) in skill.folders {
                    try folder.create(group, exclusive: true).write(file, bytes(group + "/" + file))
                }
                let encoder = PropertyListEncoder()
                encoder.outputFormat = .binary
                try folder.write(Self.filename, encoder.encode(self))
            } catch {
                try? discard(in: root)
                throw error
            }
        }

        func discard(in root: SkillFolder) throws {
            let folder = try root.require(skill.rawValue)
            try folder.discard("SKILL.md")
            for (group, file) in skill.folders {
                try folder.child(group)?.discard(file)
                try folder.discard(group, directory: true)
            }
            try folder.discard(Self.filename)
            try root.discard(skill.rawValue, directory: true)
        }
    }

    enum State: Sendable {
        case missing, installed, update, newer, modified, unmanaged, unavailable
    }

    struct Entry: Sendable, Equatable {
        let skill: Skill
        let state: State
        let legacy: Bool
        fileprivate let bundled: Receipt
        fileprivate let owned: Receipt?
        var version: String? { owned?.version }
    }

    enum Action: Sendable { case install, update, remove }

    struct Status: Sendable, Equatable {
        let version: String
        let entries: [Entry]
        var offer: Action? {
            guard entries.allSatisfy({ !$0.legacy && [.missing, .installed, .update].contains($0.state) }) else {
                return nil
            }
            if entries.allSatisfy({ $0.state == .missing }) { return .install }
            if entries.contains(where: { $0.state != .installed }) { return .update }
            return nil
        }
        var removable: [Skill] { entries.compactMap { $0.owned?.skill } }
        var complete: Bool { entries.allSatisfy { $0.state == .installed && !$0.legacy } }

        // A missing or user-edited folder needs a decision in the manager.
        // An upgrade reminder must never double as a first-install prompt.
        var canSuggestUpdate: Bool {
            offer == .update && entries.allSatisfy { $0.owned != nil }
        }
    }

    let home: URL
    let resources: URL

    private struct Manifest: Decodable { let name: String, version: String }

    // Compare the numeric identifiers of stable releases (including 1.10
    // vs 1.9). Unknown versions are never automatically replaced.
    private func release(_ value: String) throws -> [Int] {
        let parts = value.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 3 else { throw SkillIssue("扩展版本号无效。") }
        return try parts.map {
            guard let n = Int($0), n >= 0, String(n) == $0 else { throw SkillIssue("扩展版本号无效。") }
            return n
        }
    }

    private func bundle() throws -> (version: String, items: [Receipt]) {
        do {
            let root = try SkillFolder(root: resources)
            try root.checkNames(["plugin.json", "skills"])
            let info = try JSONDecoder().decode(Manifest.self, from: root.read("plugin.json"))
            guard info.name == "sunpig" else { throw SkillIssue("扩展名称无效。") }
            _ = try release(info.version)
            let skills = try root.require("skills")
            try skills.checkNames(Set(Skill.allCases.map(\.rawValue)))
            let items = try Skill.allCases.map { skill in
                let files = try skill.files(in: skills.require(skill.rawValue), installed: false)
                guard let data = files["SKILL.md"], let text = String(data: data, encoding: .utf8),
                      text.hasPrefix("---\n"), let end = text.range(of: "\n---\n"),
                      text[..<end.lowerBound].split(separator: "\n").contains(Substring("name: " + skill.rawValue))
                else { throw SkillIssue("技能名称无效。") }
                return Receipt(skill, version: info.version, files: files)
            }
            return (info.version, items)
        } catch {
            throw SkillIssue("应用随附的 Codex 资源缺失或不完整。请使用完整打包的 SunPig Markdown。")
        }
    }

    private func checked(_ skill: Skill, in folder: SkillFolder) throws -> Receipt {
        let data = try folder.read(Receipt.filename, limit: 5_242_880)
        let saved = try PropertyListDecoder().decode(Receipt.self, from: data)
        _ = try release(saved.version)
        let actual = try Receipt(skill, version: saved.version, files: skill.files(in: folder, installed: true))
        guard saved == actual else { throw SkillIssue("本地文件已更改。") }
        return saved
    }

    private func entry(_ bundled: Receipt, skills: SkillFolder?, legacy: SkillFolder?) throws -> Entry {
        let name = bundled.skill.rawValue
        let duplicate = try legacy?.contains(name) == true
        func result(_ state: State, _ owned: Receipt? = nil) -> Entry {
            Entry(skill: bundled.skill, state: state, legacy: duplicate, bundled: bundled, owned: owned)
        }
        guard let skills, try skills.contains(name) else { return result(.missing) }
        guard let folder = try? skills.require(name) else { return result(.unavailable) }
        guard try folder.contains(Receipt.filename) else { return result(.unmanaged) }
        guard let saved = try? checked(bundled.skill, in: folder) else { return result(.modified) }
        if saved.version == bundled.version {
            // Different contents claiming the same release are ambiguous.
            // Preserve the folder even if a matching local receipt exists.
            return saved == bundled ? result(.installed, saved) : result(.modified)
        }
        let older = try release(saved.version).lexicographicallyPrecedes(release(bundled.version))
        return result(older ? .update : .newer, saved)
    }

    /// Read-only. Looking at integration settings must never create a folder.
    func inspect() throws -> Status {
        let payload = try bundle()
        let user = try SkillFolder(root: home)
        let skills = try user.child(".agents")?.child("skills")
        let legacy = try user.child(".codex")?.child("skills")
        return try Status(version: payload.version, entries: payload.items.map {
            try entry($0, skills: skills, legacy: legacy)
        })
    }

    /// Probe just our own receipts before loading the bundled skills at launch.
    func pendingUpdate() throws -> Status? {
        let user = try SkillFolder(root: home)
        guard let skills = try user.child(".agents")?.child("skills") else { return nil }
        for skill in Skill.allCases {
            guard try skills.child(skill.rawValue)?.contains(Receipt.filename) == true else { return nil }
        }
        let status = try inspect()
        return status.canSuggestUpdate ? status : nil
    }

    private struct Step {
        let old: Receipt?
        let new: Receipt?
        let skill: Skill

        func move(from stage: SkillFolder, to skills: SkillFolder, undo: Bool) throws {
            if old != nil && new != nil {
                try stage.move(skill.rawValue, to: skills, exchange: true)
            } else if (new != nil) != undo {
                try stage.move(skill.rawValue, to: skills)
            } else {
                try skills.move(skill.rawValue, to: stage)
            }
        }
    }

    private func check(_ root: SkillFolder, _ skill: Skill, _ expected: Receipt?) throws {
        let present = try root.child(skill.rawValue).map { try checked(skill, in: $0) }
        guard present == expected else { throw Self.changed }
    }

    private static let changed = SkillIssue("安装状态已变化。请重新检查后再操作。")

    /// Stage beside the discovery root, then commit whole directories. Each
    /// exchange keeps its predecessor for rollback until both checks pass.
    func apply(_ action: Action, expecting status: Status) throws -> Status {
        guard action == .remove ? !status.removable.isEmpty : status.offer == action,
              try inspect() == status else { throw Self.changed }
        let user = try SkillFolder(root: home)
        let agents = try action == .install ? user.create(".agents") : user.require(".agents")
        try agents.lock()
        let skills = try action == .install ? agents.create("skills") : agents.require("skills")
        let stagingName = ".sunpig-" + UUID().uuidString
        let stage = try agents.create(stagingName, exclusive: true)
        let steps: [Step] = status.entries.compactMap { entry in
            let new = action == .remove ? nil : entry.bundled
            guard entry.owned != new else { return nil }
            return Step(old: entry.owned, new: new, skill: entry.skill)
        }
        func verifyLocation() throws {
            guard try agents.matches(user.child(".agents")), try skills.matches(agents.child("skills")),
                  try stage.matches(agents.child(stagingName)) else { throw Self.changed }
        }
        var completed = [Step]()
        var staged = [Skill: Receipt]()
        let result: Status
        do {
            for step in steps {
                try step.new?.stage(in: stage)
                staged[step.skill] = step.new
            }
            guard try inspect() == status else { throw Self.changed }
            for step in steps {
                try verifyLocation()
                try check(skills, step.skill, step.old)
                try check(stage, step.skill, step.new)
                try step.move(from: stage, to: skills, undo: false)
                completed.append(step)
                staged[step.skill] = step.old
                try check(stage, step.skill, step.old)
                try check(skills, step.skill, step.new)
            }
            try verifyLocation()
            result = try inspect()
            guard action == .remove ? result.removable.isEmpty : result.complete else { throw Self.changed }
        } catch {
            do {
                for step in completed.reversed() {
                    try check(skills, step.skill, step.new)
                    try step.move(from: stage, to: skills, undo: true)
                    staged[step.skill] = step.new
                }
                try clean(staged, stage: stage, parent: agents, name: stagingName)
            } catch {
                throw SkillIssue("目录在操作中发生变化。请先检查 ~/.agents/\(stagingName) 中保留的文件。")
            }
            throw error
        }
        do {
            try clean(staged, stage: stage, parent: agents, name: stagingName)
        } catch {
            throw SkillIssue("技能变更已完成。暂存目录含有未清理的文件，请检查 ~/.agents/\(stagingName)。")
        }
        return result
    }

    private func clean(_ pending: [Skill: Receipt], stage: SkillFolder, parent: SkillFolder, name: String) throws {
        for (skill, record) in pending {
            try check(stage, skill, record)
            try record.discard(in: stage)
        }
        guard try stage.matches(parent.child(name)) else { throw Self.changed }
        try parent.discard(name, directory: true)
    }
}
