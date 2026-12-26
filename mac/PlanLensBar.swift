import AppKit
import ServiceManagement
import SwiftUI
import UserNotifications
import WebKit

/// What `planlens menubar` wrote down when it built this app.
struct Setup: Decodable {
  let node: String
  let cli: String
  let lang: String
}

let setup = Bundle.main.url(forResource: "planlens", withExtension: "json")
  .flatMap { try? Data(contentsOf: $0) }
  .flatMap { try? JSONDecoder().decode(Setup.self, from: $0) }
let isChinese = setup?.lang != "en"
func say(_ chinese: String, _ english: String) -> String { isChinese ? chinese : english }

let ownFolder = FileManager.default.homeDirectoryForCurrentUser.appending(path: ".planlens")

// MARK: - What the services tell

struct Standing: Decodable, Equatable {
  let tone: String
  let text: String
}

struct Waiting: Decodable, Equatable {
  let title: String
  let summary: String?
}

/// Something that goes on in a project.
struct Work: Decodable, Equatable {
  let title: String
  let part: String?
  let at: String
  /// Somebody is at it right now. Otherwise it is committed and waits to be merged.
  let isRunning: Bool

  var ago: String {
    let format = ISO8601DateFormatter()
    format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    guard let date = format.date(from: at) else { return "" }
    if Date().timeIntervalSince(date) < 60 { return say("刚刚", "just now") }
    let relative = RelativeDateTimeFormatter()
    relative.locale = Locale(identifier: isChinese ? "zh_CN" : "en_US")
    relative.unitsStyle = .short
    return relative.localizedString(for: date, relativeTo: Date())
  }
}

struct Project: Decodable, Identifiable, Equatable {
  let workspaceId: String
  let name: String
  let blueprintTitle: String?
  let url: String
  let attentionCount: Int
  let standing: Standing?
  let attentionItems: [Waiting]?
  /// Missing for a project that an older version serves.
  let inWork: [Work]?
  /// One line for each agent that leads others. Missing when there is none.
  let crews: [String]?
  /// Its service did not answer in time, or could not read the project. All the rest says nothing then.
  let problem: Problem?

  var id: String { workspaceId }
  /// The part before a subtitle: a menu has no room for more.
  var title: String {
    let full = (blueprintTitle ?? "").isEmpty ? name : blueprintTitle!
    return full.components(separatedBy: " · ").first ?? full
  }
  var isBroken: Bool { standing?.tone == "danger" }
}

struct Problem: Decodable, Equatable { let code: String }
private struct Fleet: Decodable { let fleet: [Project] }
private struct Service: Decodable { let port: Int }

/// Every service knows about all projects, so it is enough that one of them answers.
func readFleet() async -> [Project]? {
  let chosen = ProcessInfo.processInfo.environment["PLANLENS_REGISTRY_PATH"]
  let file = chosen.map { URL(fileURLWithPath: $0) } ?? ownFolder.appending(path: "registry.json")
  guard let data = try? Data(contentsOf: file),
    let services = try? JSONDecoder().decode([Service].self, from: data)
  else { return nil }
  for service in services {
    var request = URLRequest(
      url: URL(
        string: "http://127.0.0.1:\(service.port)/api/fleet?lang=\(isChinese ? "zh" : "en")")!)
    request.timeoutInterval = 30
    guard let (body, answer) = try? await URLSession.shared.data(for: request),
      (answer as? HTTPURLResponse)?.statusCode == 200,
      let found = try? JSONDecoder().decode(Fleet.self, from: body)
    else { continue }
    return found.fleet
  }
  return nil
}

/// Opens every project that was open when the computer went down. Services end with nobody but
/// themselves, so they outlive this app.
func startServices() async {
  guard let setup else { return }
  // An app is started without what the owner's shell sets up, and checks need that to find their tools.
  let own = ProcessInfo.processInfo.environment["SHELL"] ?? ""
  let shell = own.hasSuffix("/zsh") || own.hasSuffix("/bash") ? own : "/bin/zsh"
  let node = URL(fileURLWithPath: setup.node).deletingLastPathComponent().path
  let process = Process()
  process.executableURL = URL(fileURLWithPath: shell)
  process.arguments = [
    "-ilc", "PATH=\"$PATH:$1\" exec node \"$2\" up", "planlens", node, setup.cli,
  ]
  process.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
  process.standardInput = FileHandle.nullDevice
  process.standardOutput = FileHandle.nullDevice
  process.standardError = FileHandle.nullDevice
  guard (try? process.run()) != nil else { return }
  // One project after the other, and right after a start of the computer each takes its time.
  let limit = Date().addingTimeInterval(20 * 60)
  while process.isRunning && Date() < limit { try? await Task.sleep(for: .milliseconds(200)) }
  if process.isRunning { process.terminate() }
}

@MainActor
final class Watcher: ObservableObject {
  @Published var projects: [Project] = []
  @Published var checkedAt: Date?
  @Published var isAsking = false
  @Published var isStarting = false
  /// Nobody answered the last time, so what is shown is from then.
  @Published var isSilent = false
  /// How each project stood when it last answered. One that is only busy for a moment is no news.
  private var answered: [String: Project] = [:]
  var onLook: (() -> Void)?
  var onNews: ((_ now: Project, _ before: Project) -> Void)?

  func start() async {
    guard !isStarting else { return }
    isStarting = true
    await startServices()
    isStarting = false
    await refresh()
  }

  func refresh() async {
    guard !isAsking else { return }
    isAsking = true
    defer { isAsking = false }
    defer { onLook?() }
    guard let found = await readFleet() else {
      isSilent = true
      return
    }
    projects = found.sorted {
      ($0.isBroken ? 0 : 1, $1.attentionCount) < ($1.isBroken ? 0 : 1, $0.attentionCount)
    }
    checkedAt = Date()
    isSilent = false
    for project in projects where project.problem == nil {
      if let before = answered.updateValue(project, forKey: project.id) { onNews?(project, before) }
    }
  }

  /// How things stand as far as anybody knows: one that gives no answer stands as it did before.
  private var known: [Project] {
    projects.compactMap { $0.problem == nil ? $0 : answered[$0.id] }
  }
  var waiting: Int { known.reduce(0) { $0 + $1.attentionCount } }
  var broken: [Project] { known.filter(\.isBroken) }
  /// Nothing can be said about at least one of them.
  var isUnsure: Bool { isSilent || projects.isEmpty || known.count < projects.count }
}

/// The logo on its grid of 24: one stroke that is a P and a lens. Its light says how things are.
func mark(light: NSColor?, size: CGFloat = 20) -> NSImage {
  NSImage(size: NSSize(width: size, height: size), flipped: true) { _ in
    let unit = size / 24
    let at = { (x: CGFloat, y: CGFloat) in NSPoint(x: x * unit, y: y * unit) }
    let stroke = NSBezierPath()
    stroke.move(to: at(6.4, 20.1))
    stroke.line(to: at(6.4, 9.5))
    stroke.appendArc(
      withCenter: at(12, 9.5), radius: 5.6 * unit, startAngle: 180, endAngle: 90, clockwise: false)
    stroke.line(to: at(10.1, 15.1))
    stroke.lineWidth = 2.1 * unit
    stroke.lineCapStyle = .round
    stroke.lineJoinStyle = .round
    NSColor.labelColor.setStroke()
    stroke.stroke()
    let dot = NSBezierPath(
      ovalIn: NSRect(
        x: (12 - 2.6) * unit, y: (9.5 - 2.6) * unit, width: 5.2 * unit, height: 5.2 * unit))
    if let light {
      light.setFill()
      dot.fill()
    }
    return true
  }
}

func color(of tone: String?) -> Color {
  switch tone {
  case "danger": return .red
  case "warn": return .orange
  case "success": return .green
  default: return .gray
  }
}

// MARK: - The list under the dot

struct ListView: View {
  @ObservedObject var watcher: Watcher
  let open: (Project) -> Void
  let quit: () -> Void
  @State private var startsAtLogin = SMAppService.mainApp.status == .enabled
  @State private var refusal: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if watcher.projects.isEmpty {
        HStack {
          Text(emptyText).foregroundStyle(.secondary)
          Spacer()
          if watcher.isSilent && !watcher.isStarting {
            Button(say("打开各个项目", "Open the projects")) { Task { await watcher.start() } }
          }
        }
        .padding(16)
      }
      ForEach(watcher.projects) { project in
        Row(project: project) { open(project) }
        Divider().padding(.leading, 32)
      }
      HStack(spacing: 12) {
        Text(note).font(.caption).foregroundStyle(.secondary)
        Spacer()
        Button(say("刷新", "Refresh")) { Task { await watcher.refresh() } }.disabled(watcher.isAsking)
        Menu {
          Toggle(say("登录后自动打开", "Open at login"), isOn: $startsAtLogin)
          Divider()
          Button(say("退出", "Quit"), action: quit)
        } label: {
          Image(systemName: "ellipsis.circle")
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
      }
      .buttonStyle(.borderless).padding(.horizontal, 14).padding(.vertical, 10)
    }
    .frame(width: 360)
    .onChange(of: startsAtLogin) { _, wanted in
      guard wanted != (SMAppService.mainApp.status == .enabled) else { return }
      do {
        if wanted {
          try SMAppService.mainApp.register()
        } else {
          try SMAppService.mainApp.unregister()
        }
      } catch { refusal = error.localizedDescription }
      // The Mac may ask the owner first.
      startsAtLogin = SMAppService.mainApp.status == .enabled
      if SMAppService.mainApp.status == .requiresApproval {
        SMAppService.openSystemSettingsLoginItems()
      }
    }
    .alert(say("没设置成", "That did not work"), isPresented: .constant(refusal != nil)) {
      Button(say("好", "OK")) { refusal = nil }
    } message: {
      Text(refusal ?? "")
    }
  }

  private var emptyText: String {
    if watcher.isStarting { return say("正在打开各个项目…", "Opening the projects…") }
    return watcher.isSilent ? say("没有项目开着", "No project is open") : say("正在看…", "Looking…")
  }

  private var note: String {
    if watcher.isAsking { return say("正在看…", "Looking…") }
    guard let at = watcher.checkedAt else { return "" }
    let minutes = Int(Date().timeIntervalSince(at) / 60)
    let ago = minutes < 1 ? say("刚刚", "just now") : say("\(minutes) 分钟前", "\(minutes) min ago")
    return watcher.isSilent
      ? say("没有回应，这是\(ago)的", "No answer, this is from \(ago)") : say("\(ago)看过", "Seen \(ago)")
  }
}

/// Which agent leads others, who is at what right now, and how much is only waiting to be merged.
struct WorkRows: View {
  let work: [Work]
  let crews: [String]
  private let limit = 3

  var body: some View {
    let running = work.filter(\.isRunning)
    let waiting = work.count - running.count
    VStack(alignment: .leading, spacing: 5) {
      ForEach(Array(crews.enumerated()), id: \.offset) { _, crew in
        Text(crew).font(.callout).lineLimit(2)
      }
      ForEach(Array(running.prefix(limit).enumerated()), id: \.offset) { _, item in
        HStack(alignment: .firstTextBaseline, spacing: 7) {
          Circle().fill(.blue).frame(width: 6, height: 6).alignmentGuide(.firstTextBaseline) {
            $0[.bottom] + 2
          }
          VStack(alignment: .leading, spacing: 1) {
            Text(item.title).font(.callout).lineLimit(2)
            Text([item.part, item.ago].compactMap { $0 }.joined(separator: " · ")).font(.caption)
              .foregroundStyle(.secondary)
          }
        }
      }
      let more = [
        running.count > limit
          ? say("还有 \(running.count - limit) 件在做", "\(running.count - limit) more in work") : nil,
        waiting > 0 ? say("\(waiting) 件已提交，等合进来", "\(waiting) committed, not merged yet") : nil,
      ].compactMap { $0 }
      if !more.isEmpty {
        Text(more.joined(separator: say("，", ", "))).font(.caption).foregroundStyle(.secondary)
      }
    }
    .padding(.top, work.isEmpty && crews.isEmpty ? 0 : 4)
  }
}

struct Row: View {
  let project: Project
  let action: () -> Void
  @State private var isHovered = false

  var body: some View {
    Button(action: action) {
      HStack(alignment: .firstTextBaseline, spacing: 10) {
        Circle().fill(color(of: project.standing?.tone)).frame(width: 9, height: 9)
        VStack(alignment: .leading, spacing: 3) {
          Text(project.title).font(.headline)
          Text(standing).font(.callout).foregroundStyle(.secondary)
          ForEach(Array((project.attentionItems ?? []).prefix(3).enumerated()), id: \.offset) {
            _, item in
            Text("· \(item.title)").font(.callout).lineLimit(1)
          }
          WorkRows(work: project.inWork ?? [], crews: project.crews ?? [])
        }
        Spacer(minLength: 8)
        Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary)
      }
      .padding(.horizontal, 14).padding(.vertical, 11)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(isHovered ? Color.primary.opacity(0.07) : .clear)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { isHovered = $0 }
  }

  private var standing: String {
    if project.problem?.code == "NO_ANSWER" {
      return say("太忙，这次没答上来", "Too busy to answer this time")
    }
    return project.standing?.text
      ?? say("看不到现状，点开看原因", "Its state cannot be read, open it to see why")
  }
}

// MARK: - One window for all projects

@MainActor
final class Pages: ObservableObject {
  @Published var shown: Project?
}

struct PageView: NSViewRepresentable {
  let url: URL

  final class Guide: NSObject, WKUIDelegate, WKNavigationDelegate {
    var asked: URL?
    /// Another site has no business in here.
    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction) async
      -> WKNavigationActionPolicy
    {
      guard let url = action.request.url, url.host() != "127.0.0.1",
        url.scheme?.hasPrefix("http") == true
      else { return .allow }
      NSWorkspace.shared.open(url)
      return .cancel
    }
    /// The page connects again by itself, but only once it is there.
    func webView(
      _ view: WKWebView, didFailProvisionalNavigation _: WKNavigation!, withError _: Error
    ) {
      let failed = asked
      DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self, weak view] in
        guard let view, let failed, self?.asked == failed else { return }
        view.load(URLRequest(url: failed))
      }
    }
    func webView(
      _ view: WKWebView, createWebViewWith _: WKWebViewConfiguration,
      for action: WKNavigationAction, windowFeatures _: WKWindowFeatures
    ) -> WKWebView? {
      if let url = action.request.url, url.scheme?.hasPrefix("http") == true {
        NSWorkspace.shared.open(url)
      }
      return nil
    }
    func webView(
      _ view: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
      initiatedByFrame _: WKFrameInfo
    ) async -> Bool {
      let alert = NSAlert()
      alert.messageText = message
      alert.addButton(withTitle: say("好", "OK"))
      alert.addButton(withTitle: say("取消", "Cancel"))
      return alert.runModal() == .alertFirstButtonReturn
    }
  }

  func makeCoordinator() -> Guide { Guide() }
  func makeNSView(context: Context) -> WKWebView {
    let view = WKWebView()
    view.uiDelegate = context.coordinator
    view.navigationDelegate = context.coordinator
    view.underPageBackgroundColor = .black
    return view
  }
  func updateNSView(_ view: WKWebView, context: Context) {
    guard context.coordinator.asked != url else { return }
    context.coordinator.asked = url
    view.load(URLRequest(url: url))
  }
}

struct WindowView: View {
  @ObservedObject var watcher: Watcher
  @ObservedObject var pages: Pages

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 6) {
        ForEach(watcher.projects) { project in
          Button {
            pages.shown = project
          } label: {
            HStack(spacing: 6) {
              Circle().fill(color(of: project.standing?.tone)).frame(width: 8, height: 8)
              Text(project.title)
              if project.attentionCount > 0 {
                Text("\(project.attentionCount)").font(.caption).monospacedDigit()
              }
            }
            .padding(.horizontal, 10).padding(.vertical, 5)
            .background(
              project.id == pages.shown?.id ? Color.primary.opacity(0.12) : .clear, in: Capsule()
            )
            .contentShape(Capsule())
          }
          .buttonStyle(.plain)
        }
        Spacer()
      }
      .padding(.leading, 78).padding(.trailing, 12).frame(height: 38)
      .background(Color(nsColor: .windowBackgroundColor))
      if let shown = pages.shown, let url = URL(string: shown.url) { PageView(url: url) }
    }
    .ignoresSafeArea()
    .frame(minWidth: 760, minHeight: 520)
  }
}

// MARK: - The dot

@MainActor
final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, UNUserNotificationCenterDelegate
{
  private let watcher = Watcher()
  private let pages = Pages()
  private let popover = NSPopover()
  private var item: NSStatusItem!
  private var window: NSWindow?

  func applicationDidFinishLaunching(_: Notification) {
    NSApp.mainMenu = makeMenu()
    item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    item.button?.action = #selector(toggle)
    item.button?.target = self
    let list = ListView(
      watcher: watcher, open: { [weak self] in self?.show($0) }, quit: { NSApp.terminate(nil) })
    let controller = NSHostingController(rootView: list)
    controller.sizingOptions = .preferredContentSize
    popover.contentViewController = controller
    popover.behavior = .transient
    // It would never finish closing when the app gets its place in the Dock meanwhile.
    popover.animates = false
    watcher.onLook = { [weak self] in self?.draw() }
    watcher.onNews = { [weak self] in self?.tell($0, $1) }
    draw()
    UNUserNotificationCenter.current().delegate = self
    DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.notePlace() }
    Task {
      await watcher.refresh()
      await watcher.start()
      while true {
        try? await Task.sleep(for: .seconds(60))
        await watcher.refresh()
      }
    }
  }

  /// Without one, not even copy and paste would work in the window.
  private func makeMenu() -> NSMenu {
    let edit = NSMenu(title: say("编辑", "Edit"))
    edit.addItem(withTitle: say("撤销", "Undo"), action: Selector(("undo:")), keyEquivalent: "z")
    edit.addItem(withTitle: say("重做", "Redo"), action: Selector(("redo:")), keyEquivalent: "Z")
    edit.addItem(.separator())
    edit.addItem(withTitle: say("剪切", "Cut"), action: #selector(NSText.cut), keyEquivalent: "x")
    edit.addItem(withTitle: say("拷贝", "Copy"), action: #selector(NSText.copy), keyEquivalent: "c")
    edit.addItem(withTitle: say("粘贴", "Paste"), action: #selector(NSText.paste), keyEquivalent: "v")
    edit.addItem(
      withTitle: say("全选", "Select All"), action: #selector(NSText.selectAll), keyEquivalent: "a")
    let own = NSMenu(title: "PlanLens")
    own.addItem(
      withTitle: say("关闭窗口", "Close Window"), action: #selector(NSWindow.performClose),
      keyEquivalent: "w")
    own.addItem(
      withTitle: say("最小化", "Minimize"), action: #selector(NSWindow.performMiniaturize),
      keyEquivalent: "m")
    own.addItem(.separator())
    own.addItem(
      withTitle: say("退出 PlanLens", "Quit PlanLens"), action: #selector(NSApplication.terminate),
      keyEquivalent: "q")
    let bar = NSMenu()
    for menu in [own, edit] {
      let entry = NSMenuItem()
      entry.submenu = menu
      bar.addItem(entry)
    }
    return bar
  }

  private func draw() {
    guard let button = item.button else { return }
    let (broken, waiting) = (watcher.broken, watcher.waiting)
    // Green only when every project says so.
    let light: NSColor? =
      watcher.isSilent
      ? nil
      : !broken.isEmpty
        ? .systemRed : waiting > 0 ? .systemOrange : watcher.isUnsure ? nil : .systemGreen
    button.image = mark(light: light)
    button.title = waiting > 0 ? " \(waiting)" : ""
    button.imagePosition = .imageLeading
    let names = broken.map(\.title).joined(separator: say("、", ", "))
    if watcher.isSilent || watcher.projects.isEmpty {
      button.toolTip = say("PlanLens：没有项目开着", "PlanLens: no project is open")
    } else if !broken.isEmpty {
      button.toolTip = say("\(names) 有东西坏了", "Something is broken in \(names)")
    } else if waiting > 0 {
      button.toolTip = say("\(waiting) 件事等你", "\(waiting) waiting for you")
    } else if watcher.isUnsure {
      button.toolTip = say("PlanLens：有项目还没答上来", "PlanLens: a project has not answered yet")
    } else {
      button.toolTip = say("PlanLens：没有东西坏着", "PlanLens: nothing is broken")
    }
    button.setAccessibilityLabel(button.toolTip)
  }

  /// Where there is a notch and little room, the system hides the mark without a word. Whoever
  /// installs this app is told by `planlens menubar`.
  private func notePlace() {
    let place = item.button?.window?.frame ?? .zero
    let room = NSScreen.screens.map { $0.auxiliaryTopRightArea ?? $0.frame }
    let isSeen = room.contains { place.minX >= $0.minX && place.maxX <= $0.maxX }
    let note = "{\"isVisible\":\(isSeen)}\n"
    try? note.write(
      to: ownFolder.appending(path: "menubar.json"), atomically: true, encoding: .utf8)
  }

  @objc private func toggle() {
    guard let button = item.button else { return }
    if popover.isShown { return popover.close() }
    Task { await watcher.refresh() }
    // Asked right after somebody has clicked, so that it is clear who asks.
    UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
    NSApp.activate()
    popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
  }

  private func show(_ project: Project) {
    popover.close()
    pages.shown = project
    if window == nil {
      let made = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 1180, height: 820),
        styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
        backing: .buffered, defer: false)
      made.titlebarAppearsTransparent = true
      made.titleVisibility = .hidden
      made.isReleasedWhenClosed = false
      made.delegate = self
      made.contentView = NSHostingView(rootView: WindowView(watcher: watcher, pages: pages))
      made.center()
      made.setFrameAutosaveName("PlanLens")
      window = made
    }
    window?.title = project.title
    // As long as there is a window, it can be found like that of any other app.
    NSApp.setActivationPolicy(.regular)
    NSApp.activate()
    window?.makeKeyAndOrderFront(nil)
  }

  func windowWillClose(_: Notification) { NSApp.setActivationPolicy(.accessory) }

  /// Only what needs somebody: something broke, or something more waits for the owner.
  private func tell(_ project: Project, _ before: Project) {
    let broke = project.isBroken && !before.isBroken
    guard broke || project.attentionCount > before.attentionCount else { return }
    let content = UNMutableNotificationContent()
    content.title = project.title
    content.body = [project.standing?.text, project.attentionItems?.first?.title].compactMap { $0 }
      .joined(separator: "\n")
    content.userInfo = ["project": project.id]
    if broke { content.sound = .default }
    UNUserNotificationCenter.current().add(
      UNNotificationRequest(identifier: project.id, content: content, trigger: nil))
  }

  nonisolated func userNotificationCenter(
    _: UNUserNotificationCenter, didReceive response: UNNotificationResponse
  ) async {
    let id = response.notification.request.content.userInfo["project"] as? String
    await MainActor.run {
      if let project = watcher.projects.first(where: { $0.id == id }) { show(project) }
    }
  }
}

@main
enum Main {
  @MainActor static func main() {
    // The Mac only listens to the app itself here. `planlens menubar --remove` asks for it.
    if CommandLine.arguments.contains("--not-at-login") {
      try? SMAppService.mainApp.unregister()
      return
    }
    let app = NSApplication.shared
    let delegate = App()
    app.delegate = delegate
    app.setActivationPolicy(.accessory)
    withExtendedLifetime(delegate) { app.run() }
  }
}
