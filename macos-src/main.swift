import Cocoa
import WebKit

// 允許無邊框透明懸浮窗在背景非啟用狀態下也能接收點擊，而不強搶使用者目前工作焦點
final class FloatingHUDPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

final class AppDelegate: NSObject, NSApplicationDelegate, WKScriptMessageHandler, NSWindowDelegate {
    private var statusItem: NSStatusItem!
    private var hudPanel: FloatingHUDPanel!
    private var hudWebView: WKWebView!
    private var dashboardWindow: NSWindow?
    private var dashboardWebView: WKWebView?

    private var serverProcess: Process?
    private var serverPort: Int = 0
    private var serverToken: String = ""
    private var pollTimer: Timer?
    private var hoverTimer: Timer?

    // 懸浮視窗位置錨點與動態尺寸狀態
    private var dragOrigin: NSPoint = .zero
    private var isDraggingHUD: Bool = false
    private var isHUDExpanded: Bool = false
    private var lastInsideTimestamp: TimeInterval = 0

    // 改用「停靠側邊錨點」：靠右半螢幕時鎖定右緣（anchorEdgeX = frame.maxX），
    // 靠左半螢幕時鎖定左緣（anchorEdgeX = frame.minX），展開或縮合時膠囊完全不會跳動！
    private var dockRight: Bool = true
    private var anchorEdgeX: CGFloat = 0
    private var anchorTopY: CGFloat = 0
    private var currentWidth: CGFloat = 180
    private var currentHeight: CGFloat = 58

    private let defaults = UserDefaults.standard
    private let kShowHud = "vektor.showFloatingHUD"
    private let kOnlyAIApps = "vektor.onlyWhenAIActive"
    private let kSavedEdgeX = "vektor.hudEdgeX.v2"
    private let kSavedTopY = "vektor.hudTopY.v2"
    private let kSavedDockRight = "vektor.hudDockRight.v2"

    private var showHudMenuItem: NSMenuItem!
    private var showTasksMenuItem: NSMenuItem!
    private var onlyAIMenuItem: NSMenuItem!
    private var loginMenuItem: NSMenuItem!
    private var showTasksInHud: Bool = true

    private let launchAgentLabel = "com.vektor.ai-usage-hud"
    private var launchAgentPath: String {
        NSHomeDirectory() + "/Library/LaunchAgents/\(launchAgentLabel).plist"
    }

    private let aiAppKeywords = [
        "antigravity", "codex", "claude", "cursor", "terminal",
        "iterm", "warp", "ghostty", "code", "ai usage hud"
    ]

    func applicationDidFinishLaunching(_ notification: Notification) {
        if let bundleId = Bundle.main.bundleIdentifier {
            for app in NSRunningApplication.runningApplications(withBundleIdentifier: bundleId) {
                if app.processIdentifier != ProcessInfo.processInfo.processIdentifier {
                    app.terminate()
                }
            }
        }

        if defaults.object(forKey: kShowHud) == nil {
            defaults.set(true, forKey: kShowHud)
        }

        setupMenuBar()
        setupFloatingHUD()
        observeActiveAppChanges()
        startGlobalHoverMonitor()
        startBackendBridge()
    }

    func applicationWillTerminate(_ notification: Notification) {
        pollTimer?.invalidate()
        hoverTimer?.invalidate()
        if let proc = serverProcess, proc.isRunning {
            proc.terminate()
        }
    }

    // MARK: - Menu Bar 設定
    private func setupMenuBar() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let btn = statusItem.button {
            btn.title = "⚡ VZX…"
            btn.font = NSFont.monospacedSystemFont(ofSize: 11.5, weight: .medium)
        }

        let menu = NSMenu()

        let openItem = NSMenuItem(title: "開啟 VEKTOR 用量儀表板", action: #selector(openDashboard), keyEquivalent: "d")
        openItem.target = self
        menu.addItem(openItem)

        menu.addItem(.separator())

        showHudMenuItem = NSMenuItem(title: "顯示桌面懸浮小窗", action: #selector(toggleShowHUD), keyEquivalent: "h")
        showHudMenuItem.target = self
        showHudMenuItem.state = defaults.bool(forKey: kShowHud) ? .on : .off
        menu.addItem(showHudMenuItem)

        showTasksMenuItem = NSMenuItem(title: "在懸浮窗顯示 Agent 任務動態", action: #selector(toggleShowTasks), keyEquivalent: "")
        showTasksMenuItem.target = self
        showTasksMenuItem.state = .on
        menu.addItem(showTasksMenuItem)

        onlyAIMenuItem = NSMenuItem(title: "只在開啟 AI 工具時顯示懸浮窗", action: #selector(toggleOnlyAIApps), keyEquivalent: "")
        onlyAIMenuItem.target = self
        onlyAIMenuItem.state = defaults.bool(forKey: kOnlyAIApps) ? .on : .off
        menu.addItem(onlyAIMenuItem)

        let resetPosItem = NSMenuItem(title: "重置懸浮窗位置（右上角）", action: #selector(resetHUDPosition), keyEquivalent: "")
        resetPosItem.target = self
        menu.addItem(resetPosItem)

        menu.addItem(.separator())

        loginMenuItem = NSMenuItem(title: "開機自動啟動", action: #selector(toggleLaunchAtLogin), keyEquivalent: "")
        loginMenuItem.target = self
        loginMenuItem.state = FileManager.default.fileExists(atPath: launchAgentPath) ? .on : .off
        menu.addItem(loginMenuItem)

        let refreshItem = NSMenuItem(title: "立即重新整理", action: #selector(manualRefresh), keyEquivalent: "r")
        refreshItem.target = self
        menu.addItem(refreshItem)

        menu.addItem(.separator())

        let quitItem = NSMenuItem(title: "結束 AI Usage HUD", action: #selector(quitApp), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)

        statusItem.menu = menu
    }

    // MARK: - 桌面懸浮迷你膠囊視窗
    private func setupFloatingHUD() {
        let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        if defaults.object(forKey: kSavedEdgeX) != nil && defaults.object(forKey: kSavedTopY) != nil {
            dockRight = defaults.bool(forKey: kSavedDockRight)
            anchorEdgeX = CGFloat(defaults.double(forKey: kSavedEdgeX))
            anchorTopY = CGFloat(defaults.double(forKey: kSavedTopY))
        } else {
            dockRight = true
            anchorEdgeX = screen.maxX - 12
            anchorTopY = screen.maxY - 10
        }

        let initialX = dockRight ? (anchorEdgeX - currentWidth) : anchorEdgeX
        let initialRect = NSRect(
            x: initialX,
            y: anchorTopY - currentHeight,
            width: currentWidth,
            height: currentHeight
        )

        hudPanel = FloatingHUDPanel(
            contentRect: initialRect,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        hudPanel.level = .floating
        hudPanel.isOpaque = false
        hudPanel.backgroundColor = .clear
        hudPanel.hasShadow = false
        hudPanel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        hudPanel.isMovableByWindowBackground = false
        hudPanel.ignoresMouseEvents = false

        let config = WKWebViewConfiguration()
        config.userContentController.add(self, name: "hud")

        hudWebView = WKWebView(frame: hudPanel.contentView!.bounds, configuration: config)
        hudWebView.autoresizingMask = [.width, .height]
        hudWebView.setValue(false, forKey: "drawsBackground")
        hudPanel.contentView?.addSubview(hudWebView)

        updateHUDVisibility()
    }

    // MARK: - 全局滑鼠懸浮感應（關鍵修正！）
    // 為什麼不能靠 WKWebView 內建的 mouseenter？
    // 因為 macOS 上當焦點在別的 App（例如 Antigravity、Chrome）時，非啟用視窗裡的 WKWebView 不會收到 DOM hover 事件。
    // 透過 AppKit 原生 NSEvent.mouseLocation（免輔助使用權限、全系統有效）每 50ms 檢查滑鼠是否在懸浮窗範圍內，
    // 就能做到「不點視窗、在任何 App 工作時只要滑鼠移過去立刻展開詳情，移開自動收合」！
    private func startGlobalHoverMonitor() {
        let timer = Timer(timeInterval: 0.05, repeats: true) { [weak self] _ in
            self?.checkGlobalHover()
        }
        RunLoop.main.add(timer, forMode: .common)
        hoverTimer = timer
    }

    private func checkGlobalHover() {
        guard hudPanel.isVisible, !isDraggingHUD, serverPort > 0 else { return }
        let mouse = NSEvent.mouseLocation
        // 內縮 4px 避免滑鼠擦過透明邊光外緣就誤觸，展開時涵蓋整個詳情卡區域
        let hitRect = isHUDExpanded
            ? hudPanel.frame.insetBy(dx: -4, dy: -4)
            : hudPanel.frame.insetBy(dx: 4, dy: 4)
        let inside = hitRect.contains(mouse)
        let now = Date.timeIntervalSinceReferenceDate

        if inside {
            lastInsideTimestamp = now
            if !isHUDExpanded {
                isHUDExpanded = true
                hudWebView.evaluateJavaScript("window.__setExpanded && window.__setExpanded(true);", completionHandler: nil)
            }
        } else if isHUDExpanded {
            // 移開 200ms 後平滑收合，避免滑鼠從膠囊移動到下方詳情卡瞬間閃爍
            if now - lastInsideTimestamp > 0.20 {
                isHUDExpanded = false
                hudWebView.evaluateJavaScript("window.__setExpanded && window.__setExpanded(false);", completionHandler: nil)
            }
        }
    }

    // MARK: - 啟動內嵌 Node 本機資料引擎
    private func resolveStartScript() -> String? {
        let installed = NSHomeDirectory() + "/.gemini/config/plugins/model-usage/bin/start.sh"
        if FileManager.default.fileExists(atPath: installed) {
            return installed
        }
        if let resPath = Bundle.main.resourcePath {
            let bundled = resPath + "/plugin/bin/start.sh"
            if FileManager.default.fileExists(atPath: bundled) {
                return bundled
            }
        }
        return nil
    }

    private func startBackendBridge() {
        guard let scriptPath = resolveStartScript() else {
            statusItem.button?.title = "⚡ 未安裝插件"
            return
        }

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/bin/sh")
        proc.arguments = [scriptPath, "--hud-server"]

        let stdoutPipe = Pipe()
        proc.standardOutput = stdoutPipe
        proc.standardError = FileHandle.nullDevice

        do {
            try proc.run()
            serverProcess = proc
        } catch {
            statusItem.button?.title = "⚡ 啟動失敗"
            return
        }

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let handle = stdoutPipe.fileHandleForReading
            var buffer = Data()
            while true {
                let chunk = handle.availableData
                if chunk.isEmpty { break }
                buffer.append(chunk)
                if let nlIdx = buffer.firstIndex(of: 10) {
                    let lineData = buffer.subdata(in: 0..<nlIdx)
                    if let obj = try? JSONSerialization.jsonObject(with: lineData) as? [String: Any],
                       let port = obj["port"] as? Int,
                       let token = obj["token"] as? String {
                        DispatchQueue.main.async {
                            self?.onBridgeReady(port: port, token: token)
                        }
                    }
                    break
                }
            }
        }
    }

    private func onBridgeReady(port: Int, token: String) {
        serverPort = port
        serverToken = token

        if let url = URL(string: "http://127.0.0.1:\(port)/hud?token=\(token)") {
            hudWebView.load(URLRequest(url: url))
        }

        fetchMenuBarStats()
        pollTimer = Timer.scheduledTimer(withTimeInterval: 8.0, repeats: true) { [weak self] _ in
            self?.fetchMenuBarStats()
        }
    }

    private func fetchMenuBarStats() {
        guard serverPort > 0,
              let url = URL(string: "http://127.0.0.1:\(serverPort)/api/stats?token=\(serverToken)&range=24h")
        else { return }

        URLSession.shared.dataTask(with: url) { [weak self] data, _, _ in
            guard let data = data,
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let text = obj["menuBarText"] as? String
            else { return }

            DispatchQueue.main.async {
                self?.statusItem.button?.title = "⚡ \(text)"
                if let tasks = obj["tasks"] as? [String: Any],
                   let show = tasks["showInHud"] as? Bool {
                    self?.showTasksInHud = show
                    self?.showTasksMenuItem.state = show ? .on : .off
                }
            }
        }.resume()
    }

    // MARK: - 接收懸浮小窗 JS 訊息（動態尺寸、拖曳、點擊開啟儀表板）
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let type = body["type"] as? String else { return }

        switch type {
        case "resize":
            let w = CGFloat((body["width"] as? Double) ?? 180)
            let h = CGFloat((body["height"] as? Double) ?? 58)
            resizeHUDKeepingAnchor(width: w, height: h)

        case "dragStart":
            isDraggingHUD = true
            dragOrigin = hudPanel.frame.origin

        case "dragMove":
            let dx = CGFloat((body["dx"] as? Double) ?? 0)
            let dy = CGFloat((body["dy"] as? Double) ?? 0)
            var nextOrigin = NSPoint(x: dragOrigin.x + dx, y: dragOrigin.y - dy)
            let screen = (hudPanel.screen ?? NSScreen.main)?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
            nextOrigin.x = max(screen.minX, min(screen.maxX - hudPanel.frame.width, nextOrigin.x))
            nextOrigin.y = max(screen.minY, min(screen.maxY - hudPanel.frame.height, nextOrigin.y))
            hudPanel.setFrameOrigin(nextOrigin)

            // 依視窗中心在螢幕左半或右半自動決定停靠對齊方向
            let midX = nextOrigin.x + hudPanel.frame.width / 2
            dockRight = midX >= screen.midX
            anchorEdgeX = dockRight ? (nextOrigin.x + hudPanel.frame.width) : nextOrigin.x
            anchorTopY = nextOrigin.y + hudPanel.frame.height
            defaults.set(dockRight, forKey: kSavedDockRight)
            defaults.set(Double(anchorEdgeX), forKey: kSavedEdgeX)
            defaults.set(Double(anchorTopY), forKey: kSavedTopY)
            syncDockSideToJS()

        case "dragEnd":
            isDraggingHUD = false
            lastInsideTimestamp = Date.timeIntervalSinceReferenceDate

        case "openDashboard":
            openDashboard()

        case "syncMenuBar":
            fetchMenuBarStats()

        default:
            break
        }
    }

    private func syncDockSideToJS() {
        let side = dockRight ? "right" : "left"
        hudWebView.evaluateJavaScript("window.__setDockSide && window.__setDockSide('\(side)');", completionHandler: nil)
    }

    private func resizeHUDKeepingAnchor(width: CGFloat, height: CGFloat) {
        currentWidth = width
        currentHeight = height
        syncDockSideToJS()

        let screen = (hudPanel.screen ?? NSScreen.main)?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        var x = dockRight ? (anchorEdgeX - width) : anchorEdgeX
        x = max(screen.minX + 2, min(screen.maxX - width - 2, x))

        var y = anchorTopY - height
        if y < screen.minY + 4 {
            y = screen.minY + 4
        }

        let targetFrame = NSRect(x: x, y: y, width: width, height: height)
        hudPanel.setFrame(targetFrame, display: true, animate: false)
    }

    // MARK: - 完整 VEKTOR 儀表板視窗
    @objc private func openDashboard() {
        guard serverPort > 0,
              let url = URL(string: "http://127.0.0.1:\(serverPort)/dashboard?token=\(serverToken)")
        else { return }

        if dashboardWindow == nil {
            // 使用標準深色 .titled 標題列（不加 fullSizeContentView），確保使用者能直接拖曳標題列移動視窗而不被 WKWebView 搶走滑鼠事件
            let win = NSWindow(
                contentRect: NSRect(x: 0, y: 0, width: 1040, height: 760),
                styleMask: [.titled, .closable, .miniaturizable, .resizable],
                backing: .buffered,
                defer: false
            )
            win.title = "VEKTOR // AI Agent 用量監控中心"
            win.appearance = NSAppearance(named: .darkAqua)
            win.backgroundColor = NSColor(red: 0.059, green: 0.055, blue: 0.078, alpha: 1.0)
            win.isReleasedWhenClosed = false
            win.delegate = self
            win.center()

            let web = WKWebView(frame: win.contentView!.bounds)
            web.autoresizingMask = [.width, .height]
            web.setValue(false, forKey: "drawsBackground")
            win.contentView?.addSubview(web)

            dashboardWindow = win
            dashboardWebView = web
            web.load(URLRequest(url: url))
        } else {
            // 已載入過時直接呼叫前端刷新，避免每次點開都重新載入整個頁面造成延遲
            dashboardWebView?.evaluateJavaScript("window.__dashRefresh && window.__dashRefresh();", completionHandler: nil)
        }

        dashboardWindow?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func windowWillClose(_ notification: Notification) {
        manualRefresh()
    }

    // MARK: - 選單動作與前景偵測
    private func observeActiveAppChanges() {
        NSWorkspace.shared.notificationCenter.addObserver(
            self,
            selector: #selector(onActiveAppChanged),
            name: NSWorkspace.didActivateApplicationNotification,
            object: nil
        )
    }

    @objc private func onActiveAppChanged() {
        updateHUDVisibility()
    }

    private func updateHUDVisibility() {
        let shouldShow = defaults.bool(forKey: kShowHud)
        if !shouldShow {
            hudPanel.orderOut(nil)
            return
        }
        if defaults.bool(forKey: kOnlyAIApps) {
            let frontName = (NSWorkspace.shared.frontmostApplication?.localizedName ?? "").lowercased()
            let matches = aiAppKeywords.contains { frontName.contains($0) }
            if matches {
                hudPanel.orderFrontRegardless()
            } else {
                hudPanel.orderOut(nil)
            }
        } else {
            hudPanel.orderFrontRegardless()
        }
    }

    @objc private func toggleShowHUD() {
        let next = !defaults.bool(forKey: kShowHud)
        defaults.set(next, forKey: kShowHud)
        showHudMenuItem.state = next ? .on : .off
        updateHUDVisibility()
    }

    @objc private func toggleShowTasks() {
        guard serverPort > 0,
              let url = URL(string: "http://127.0.0.1:\(serverPort)/api/settings?token=\(serverToken)")
        else { return }
        let next = !showTasksInHud
        showTasksInHud = next
        showTasksMenuItem.state = next ? .on : .off
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["hud": ["showTasksInHud": next]])
        URLSession.shared.dataTask(with: req) { [weak self] _, _, _ in
            DispatchQueue.main.async {
                self?.manualRefresh()
            }
        }.resume()
    }

    @objc private func toggleOnlyAIApps() {
        let next = !defaults.bool(forKey: kOnlyAIApps)
        defaults.set(next, forKey: kOnlyAIApps)
        onlyAIMenuItem.state = next ? .on : .off
        updateHUDVisibility()
    }

    @objc private func resetHUDPosition() {
        let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        dockRight = true
        anchorEdgeX = screen.maxX - 12
        anchorTopY = screen.maxY - 10
        defaults.set(dockRight, forKey: kSavedDockRight)
        defaults.set(Double(anchorEdgeX), forKey: kSavedEdgeX)
        defaults.set(Double(anchorTopY), forKey: kSavedTopY)
        resizeHUDKeepingAnchor(width: currentWidth, height: currentHeight)
        hudPanel.orderFrontRegardless()
    }

    @objc private func toggleLaunchAtLogin() {
        let fm = FileManager.default
        if fm.fileExists(atPath: launchAgentPath) {
            try? fm.removeItem(atPath: launchAgentPath)
            loginMenuItem.state = .off
        } else {
            let exePath = Bundle.main.executablePath ?? ""
            let dir = (launchAgentPath as NSString).deletingLastPathComponent
            try? fm.createDirectory(atPath: dir, withIntermediateDirectories: true)
            let plist = """
            <?xml version="1.0" encoding="UTF-8"?>
            <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
            <plist version="1.0">
            <dict>
                <key>Label</key>
                <string>\(launchAgentLabel)</string>
                <key>ProgramArguments</key>
                <array>
                    <string>\(exePath)</string>
                </array>
                <key>RunAtLoad</key>
                <true/>
            </dict>
            </plist>
            """
            try? plist.write(toFile: launchAgentPath, atomically: true, encoding: .utf8)
            loginMenuItem.state = .on
        }
    }

    @objc private func manualRefresh() {
        fetchMenuBarStats()
        hudWebView.evaluateJavaScript("window.__hudRefresh && window.__hudRefresh();", completionHandler: nil)
    }

    @objc private func quitApp() {
        NSApp.terminate(nil)
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = AppDelegate()
app.delegate = delegate
app.run()
