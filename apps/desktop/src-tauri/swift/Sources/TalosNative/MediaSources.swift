// Extra now-playing sources for the Música extension, next to Apple Music / Spotify (NowPlaying in Extensions.swift):
//  • SystemMedia – the macOS system now-playing (Control Center), so any app or browser tab shows up.
//                  MediaRemote only answers Apple-signed processes since macOS 15.4, so a tiny library
//                  (native/talos-mr.m) runs inside /usr/bin/perl and talks JSON lines over a pipe.
//  • YTMusicTab  – the music.youtube.com tab in Chrome/Brave/Edge/Safari, driven with JavaScript through
//                  AppleScript: gives like and shuffle, which the system now-playing does not have.
//                  Needs "Permitir JavaScript de Apple Events" in the browser's Developer menu.
import AppKit

final class SystemMedia {
  static let shared = SystemMedia()
  private let lock = NSLock()
  private var proc: Process?
  private var input: FileHandle?
  private var buffer = Data()
  private var latest: [String: Any]?
  private var art: (key: String, url: String) = ("", "")
  private var restarts = 0
  private var stopped = true
  /// Called (on any thread) when the state or the cover changed.
  var onChange: (() -> Void)?

  private static func libraryURL() -> URL? {
    var dirs: [URL] = []
    if let r = Bundle.main.resourceURL { dirs.append(r.appendingPathComponent("mediaremote")) }
    if let e = Bundle.main.executableURL?.deletingLastPathComponent() { dirs.append(e.appendingPathComponent("mediaremote")) }
    return dirs.map { $0.appendingPathComponent("talos-mr.dylib") }.first { FileManager.default.fileExists(atPath: $0.path) }
  }

  func start() {
    lock.lock(); defer { lock.unlock() }
    stopped = false
    if proc != nil { return }
    launch()
  }

  func stop() {
    lock.lock(); defer { lock.unlock() }
    stopped = true
    try? input?.close()
    proc?.terminate()
    proc = nil; input = nil; latest = nil
  }

  /// Must hold `lock`.
  private func launch() {
    guard let lib = Self.libraryURL() else { return }
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/perl")
    p.arguments = ["-e", "use DynaLoader; my $l = DynaLoader::dl_load_file($ARGV[0], 0) or die DynaLoader::dl_error(); my $s = DynaLoader::dl_find_symbol($l, 'talos_mr_main') or die 'talos_mr_main'; DynaLoader::dl_install_xsub('main::run', $s); run();", lib.path]
    let out = Pipe(), inp = Pipe()
    p.standardOutput = out
    p.standardInput = inp
    p.standardError = FileHandle.nullDevice
    out.fileHandleForReading.readabilityHandler = { [weak self] h in
      let d = h.availableData
      if d.isEmpty { h.readabilityHandler = nil; return }
      self?.received(d)
    }
    p.terminationHandler = { [weak self] _ in self?.died() }
    do { try p.run() } catch { return }
    proc = p
    input = inp.fileHandleForWriting
  }

  private func died() {
    lock.lock()
    proc = nil; input = nil; latest = nil
    let again = !stopped && restarts < 5
    restarts += 1
    lock.unlock()
    onChange?()
    if again { DispatchQueue.global().asyncAfter(deadline: .now() + Double(restarts)) { [weak self] in
      guard let self else { return }
      self.lock.lock(); if !self.stopped && self.proc == nil { self.launch() }; self.lock.unlock()
    } }
  }

  private func received(_ d: Data) {
    lock.lock()
    buffer.append(d)
    var changed = false
    while let nl = buffer.firstIndex(of: 0x0A) {
      let line = buffer.subdata(in: buffer.startIndex..<nl)
      buffer.removeSubrange(buffer.startIndex...nl)
      guard let o = (try? JSONSerialization.jsonObject(with: line)) as? [String: Any] else { continue }
      switch o["t"] as? String {
      case "state": latest = o; restarts = 0; changed = true
      case "art":
        if let k = o["key"] as? String, let b = o["b64"] as? String {
          art = (k, "data:\((o["mime"] as? String) ?? "image/jpeg");base64,\(b)"); changed = true
        }
      default: break
      }
    }
    lock.unlock()
    if changed { onChange?() }
  }

  func send(_ line: String) {
    lock.lock(); let h = input; lock.unlock()
    h?.write(Data((line + "\n").utf8))
  }

  func snapshot() -> [String: Any]? { lock.lock(); defer { lock.unlock() }; return latest }

  func artwork(for key: String) -> String {
    lock.lock(); defer { lock.unlock() }
    return art.key == key ? art.url : ""
  }
}

enum YTMusicTab {
  /// Browsers we can script, by bundle id; the value says which AppleScript dialect.
  static let browsers: [(bundle: String, app: String, safari: Bool)] = [
    ("com.google.Chrome", "Google Chrome", false),
    ("com.brave.Browser", "Brave Browser", false),
    ("com.microsoft.edgemac", "Microsoft Edge", false),
    ("org.chromium.Chromium", "Chromium", false),
    ("com.vivaldi.Vivaldi", "Vivaldi", false),
    ("com.apple.Safari", "Safari", true),
  ]
  /// Set when the browser refused to run JavaScript (the Developer-menu switch is off).
  static var blocked: String? = nil

  static func isBrowser(_ bundle: String) -> Bool {
    browsers.contains { bundle == $0.bundle || bundle.hasPrefix($0.bundle + ".") } || bundle.hasPrefix("com.apple.WebKit")
  }

  /// Runs `js` in the first music.youtube.com tab of any running scriptable browser.
  /// Returns nil when there is no such tab (or the browser said no; see `blocked`).
  static func run(_ js: String, activate: Bool = false) -> String? {
    let esc = js.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
    for b in browsers where !NSRunningApplication.runningApplications(withBundleIdentifier: b.bundle).isEmpty {
      let exec = b.safari ? "do JavaScript \"\(esc)\" in tab ti of window wi" : "execute tab ti of window wi javascript \"\(esc)\""
      let focus = !activate ? "" : (b.safari
        ? "set current tab of window wi to tab ti of window wi\nset index of window wi to 1\nactivate"
        : "set active tab index of window wi to ti\nset index of window wi to 1\nactivate")
      let src = """
        tell application "\(b.app)"
          set us to URL of every tab of every window
          repeat with wi from 1 to count of us
            set row to item wi of us
            repeat with ti from 1 to count of row
              if (item ti of row as text) contains "music.youtube.com" then
                \(focus)
                set r to \(exec)
                if r is missing value then return ""
                return r as text
              end if
            end repeat
          end repeat
          return "<notab>"
        end tell
        """
      var err: NSDictionary?
      let r = NSAppleScript(source: src)?.executeAndReturnError(&err)
      if let err {
        let msg = (err[NSAppleScript.errorMessage] as? String) ?? ""
        if msg.localizedCaseInsensitiveContains("javascript") { blocked = b.app }
        continue
      }
      let s = r?.stringValue ?? ""
      if s == "<notab>" { continue }
      if blocked == b.app { blocked = nil }
      return s
    }
    return nil
  }

  /// Finds a player button in the new layout (ytmusic-miniplayer, by its label) or the old player bar.
  private static let findJS = """
    var F=function(re,old){var bar=document.querySelector('ytmusic-player-bar');var o=bar&&old?bar.querySelector(old):null;if(o)return o;\
    var root=document.querySelector('ytmusic-miniplayer')||document;\
    return Array.from(root.querySelectorAll('button')).find(function(b){return re.test((b.getAttribute('aria-label')||'').trim())})||null;};\
    var LIKE=/(^|[^o] )gostei|^like|^i like/i,NOT=/n[aã]o gostei|dislike/i;\
    var likeBtn=function(){var bar=document.querySelector('ytmusic-player-bar');var r=bar&&bar.querySelector('ytmusic-like-button-renderer');if(r)return {old:r};\
    var root=document.querySelector('ytmusic-miniplayer')||document;\
    return {btn:Array.from(root.querySelectorAll('button')).find(function(b){var l=b.getAttribute('aria-label')||'';return /gostei|like/i.test(l)&&!NOT.test(l)})};};
    """

  private static let readJS = """
    (function(){\(findJS)var v=document.querySelector('video');var m=navigator.mediaSession&&navigator.mediaSession.metadata;\
    var lk=likeBtn();var like=lk.old?(lk.old.getAttribute('like-status')||''):lk.btn?(lk.btn.getAttribute('aria-pressed')==='true'?'LIKE':'INDIFFERENT'):'';\
    var sh=F(/aleat|shuffle|embaralh/i,'.shuffle');var art='';\
    if(m&&m.artwork&&m.artwork.length){art=m.artwork[m.artwork.length-1].src;}\
    return JSON.stringify({title:m?m.title:'',artist:m?m.artist:'',album:m?m.album:'',art:art,paused:v?v.paused:true,\
    pos:v?v.currentTime:0,dur:v&&isFinite(v.duration)?v.duration:0,like:like,\
    shuffle:sh?(sh.getAttribute('aria-pressed')==='true'||sh.hasAttribute('active')||sh.classList.contains('active')):false,\
    url:location.href});})()
    """

  /// The tab's player as a now-playing state dictionary (same shape as NowPlaying.read).
  static func read() -> [String: Any]? {
    guard let s = run(readJS), let d = s.data(using: .utf8),
          let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
          let title = o["title"] as? String, !title.isEmpty else { return nil }
    let paused = (o["paused"] as? Bool) ?? true
    let id = "\(o["artist"] as? String ?? "")|\(title)"
    return [
      "source": "ytmusic",
      "state": paused ? "paused" : "playing",
      "title": title,
      "artist": o["artist"] as? String ?? "",
      "album": o["album"] as? String ?? "",
      "duration": (o["dur"] as? Double) ?? 0,
      "position": (o["pos"] as? Double) ?? 0,
      "id": id,
      "favorite": (o["like"] as? String) == "LIKE",
      "shuffle": (o["shuffle"] as? Bool) ?? false,
      "artUrl": bigArt(o["art"] as? String ?? ""),
      "artKey": "ytmusic:" + id,
    ]
  }

  /// YouTube Music hands the page a small cover (…=w120-h120-l90-rj); the same URL serves any size.
  static func bigArt(_ url: String) -> String {
    guard url.contains("googleusercontent.com") || url.contains("ggpht.com") else { return url }
    return url.replacingOccurrences(of: "=w\\d+-h\\d+", with: "=w1200-h1200", options: .regularExpression)
  }

  /// The video id in the YouTube Music tab's address. Plain AppleScript, so it works even with the
  /// browser's JavaScript switch off; the app uses it to show the video's large thumbnail as the cover.
  static func videoId() -> String? {
    for b in browsers where !NSRunningApplication.runningApplications(withBundleIdentifier: b.bundle).isEmpty {
      let src = "tell application \"\(b.app)\" to get URL of every tab of every window"
      var err: NSDictionary?
      guard let r = NSAppleScript(source: src)?.executeAndReturnError(&err), err == nil else { continue }
      for wi in 0..<r.numberOfItems {
        guard let row = r.atIndex(wi + 1) else { continue }
        for ti in 0..<row.numberOfItems {
          guard let u = row.atIndex(ti + 1)?.stringValue, u.contains("music.youtube.com"),
                let c = URLComponents(string: u), let v = c.queryItems?.first(where: { $0.name == "v" })?.value, !v.isEmpty else { continue }
          return v
        }
      }
    }
    return nil
  }

  /// Search YouTube Music and play the best hit (⌥Espaço → "yt <música>").
  /// With an open tab that takes scripts, the search runs inside the page (the site's own `yt-navigate`,
  /// so no reload and no "leave site?" prompt) and play is clicked on the top result, or on the first
  /// song. Otherwise the search opens in a new tab and the user picks the song.
  static func playSearch(_ query: String) {
    let q = jsString(query)
    blocked = nil
    if run(searchAndPlayJS(q, navigate: true)) == "ok" { return }
    var c = URLComponents(string: "https://music.youtube.com/search")!
    c.queryItems = [URLQueryItem(name: "q", value: query)]
    guard let u = c.url else { return }
    let hadTab = blocked != nil
    DispatchQueue.main.async { NSWorkspace.shared.open(u) }
    if hadTab { return } // scripts are off: nothing more we can do on the page
    // A fresh tab: once it has loaded, play from its results.
    Thread.sleep(forTimeInterval: 4)
    _ = run(searchAndPlayJS(q, navigate: false))
  }

  /// A JavaScript string literal (single-quoted, so the AppleScript wrapper stays simple).
  private static func jsString(_ s: String) -> String {
    var out = "'"
    for ch in s.unicodeScalars {
      switch ch {
      case "\\": out += "\\\\"
      case "'": out += "\\'"
      case "\"": out += "\\x22"
      case "\n", "\r": out += " "
      default: out.unicodeScalars.append(ch)
      }
    }
    return out + "'"
  }

  private static func searchAndPlayJS(_ q: String, navigate: Bool) -> String {
    // YouTube Music reuses the result elements between searches, so "new results" means: the address
    // carries this query and the top result's link changed (or a moment has passed, for a repeat search).
    let nav = navigate ? """
      var app=document.querySelector('ytmusic-app');if(!app)return 'no';\
      app.dispatchEvent(new CustomEvent('yt-navigate',{bubbles:true,composed:true,detail:{endpoint:{searchEndpoint:{query:Q}}}}));
      """ : ""
    return """
      (function(){var Q=\(q);\
      var top=function(){var c=document.querySelector('ytmusic-search-page ytmusic-card-shelf-renderer');var a=c&&c.querySelector('a[href*=watch], a[href*=browse]');return a?a.getAttribute('href'):'';};\
      var was=location.pathname==='/search'?top():'';\(nav)\
      var n=0;var t=setInterval(function(){n++;if(n>48){clearInterval(t);return;}\
      if(location.pathname!=='/search')return;\
      var cur=(new URLSearchParams(location.search).get('q')||'').trim().toLowerCase();\
      if(cur!==Q.trim().toLowerCase())return;\
      var h=top();if(h&&h===was&&n<12)return;\
      var card=document.querySelector('ytmusic-search-page ytmusic-card-shelf-renderer');\
      var b=card&&card.querySelector('ytmusic-play-button-renderer');\
      if(!b){var row=document.querySelector('ytmusic-search-page ytmusic-responsive-list-item-renderer');\
      if(row){b=row.querySelector('ytmusic-play-button-renderer')||row.querySelector('a[href*=watch]');}}\
      if(b){clearInterval(t);b.click();}},250);return 'ok';})()
      """
  }

  /// Plays one of the user's playlists, found by name in the site's sidebar ("yt uruguai").
  static func playPlaylist(_ name: String) {
    let n = jsString(name.lowercased())
    _ = run("""
      (function(){var N=\(n);var e=Array.from(document.querySelectorAll('ytmusic-guide-entry-renderer')).find(function(x){return x.textContent.trim().toLowerCase().indexOf(N)>=0});\
      if(!e)return 'none';(e.querySelector('tp-yt-paper-item, a, #endpoint')||e).click();\
      var k=0;var t=setInterval(function(){k++;if(k>40){clearInterval(t);return;}if(location.pathname!=='/playlist')return;\
      var b=Array.from(document.querySelectorAll('ytmusic-browse-response button,ytmusic-browse-response [role=button]')).find(function(x){var l=(x.getAttribute('aria-label')||'').toLowerCase();return /^(reproduzir|play) /.test(l)&&l.indexOf(N)>=0});\
      if(b){clearInterval(t);b.click();}},250);return 'ok';})()
      """)
  }

  /// Saves the song that is playing to a playlist ("yt uruguai add"): the player's ⋮ menu → "Salvar na
  /// playlist" → the playlist with that name.
  static func addToPlaylist(_ name: String) {
    let n = jsString(name.lowercased())
    _ = run("""
      (function(){var N=\(n);var m=document.querySelector('.ytMusicMiniPlayerMenuButton button')||document.querySelector('ytmusic-player-bar ytmusic-menu-renderer button');if(!m)return 'nomenu';m.click();\
      var step=0,k=0;var t=setInterval(function(){k++;if(k>40){clearInterval(t);return;}\
      if(step===0){var it=Array.from(document.querySelectorAll('ytmusic-menu-popup-renderer ytmusic-menu-navigation-item-renderer')).find(function(x){return /salvar na playlist|save to playlist/i.test(x.textContent)});\
      if(it){(it.querySelector('a,yt-formatted-string')||it).click();step=1;}return;}\
      var o=Array.from(document.querySelectorAll('ytmusic-add-to-playlist-renderer ytmusic-playlist-add-to-option-renderer')).find(function(x){return x.innerText.trim().split('\\n')[0].toLowerCase()===N})||\
      Array.from(document.querySelectorAll('ytmusic-add-to-playlist-renderer ytmusic-playlist-add-to-option-renderer')).find(function(x){return x.innerText.toLowerCase().indexOf(N)>=0});\
      if(o){clearInterval(t);(o.querySelector('button,#button,yt-formatted-string')||o).click();}},250);return 'ok';})()
      """)
  }

  /// Player-bar buttons; false when the tab is gone or the browser blocks scripts.
  static func command(_ cmd: String, _ arg: Double) -> Bool {
    let click = { (re: String, old: String) in "(function(){\(findJS)var b=F(\(re),'\(old)');if(!b)return 'no';b.click();return 'ok';})()" }
    let js: String
    switch cmd {
    case "toggle": js = click("/^(pausar|reproduzir|pause|play)$/i", "#play-pause-button")
    case "next": js = click("/^(avançar|próxima|next)$/i", ".next-button")
    case "prev": js = click("/^(anterior|voltar|previous)$/i", ".previous-button")
    case "seek": js = "(function(){var v=document.querySelector('video');if(!v)return 'no';v.currentTime=\(arg);return 'ok';})()"
    case "favorite":
      js = "(function(){\(findJS)var l=likeBtn();var b=l.old?l.old.querySelector('#button-shape-like button, .like'):l.btn;if(!b)return 'no';b.click();return 'ok';})()"
    case "shuffle": js = click("/aleat|shuffle|embaralh/i", ".shuffle")
    case "open": return run("'ok'", activate: true) == "ok"
    default: return false
    }
    return run(js) == "ok"
  }
}

// MARK: - Claude on the web (⌥Espaço → "c <pergunta>", "Claude por voz")

/// Opens a new incognito chat on claude.ai in the default browser and, where the browser takes
/// scripts from Apple Events, finishes the job on that new tab: sends the question, or starts voice
/// mode. Only the front window's active tab, and only while it is still a new chat, is ever touched,
/// so the user's other Claude tabs are left alone.
enum ClaudeWeb {
  static func open(mode: String, query: String) {
    var c = URLComponents(string: "https://claude.ai/new")!
    var items = [URLQueryItem(name: "incognito", value: nil)]
    let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
    if mode == "text", !q.isEmpty { items.append(URLQueryItem(name: "q", value: q)) }
    c.queryItems = items
    guard let url = c.url else { return }
    DispatchQueue.main.async { NSWorkspace.shared.open(url) }
    let js: String
    switch mode {
    case "voice": js = voiceJS
    case "text" where !q.isEmpty: js = sendJS(q)
    default: return
    }
    // The page takes a few seconds to come up; try for ~15 s.
    Thread.sleep(forTimeInterval: 2.5)
    for _ in 0..<12 {
      let r = runOnNewChat(js)
      if r == "ok" || r == nil { return }  // done, or scripts are off / no browser
      Thread.sleep(forTimeInterval: 1.0)
    }
  }

  private static func jsString(_ s: String) -> String {
    var out = "'"
    for ch in s.unicodeScalars {
      switch ch {
      case "\\": out += "\\\\"
      case "'": out += "\\'"
      case "\"": out += "\\x22"
      case "\n", "\r": out += "\\n"
      default: out.unicodeScalars.append(ch)
      }
    }
    return out + "'"
  }

  private static let voiceJS = """
    (function(){var b=Array.from(document.querySelectorAll('button')).find(function(x){return /modo de voz|voice mode/i.test(x.getAttribute('aria-label')||'')});\
    if(!b||b.disabled)return 'wait';b.click();return 'ok';})()
    """

  /// The question normally arrives through `?q=`; if the box is still empty after a moment it is typed in.
  private static func sendJS(_ q: String) -> String {
    return """
      (function(){var Q=\(jsString(q));var ed=document.querySelector('.ProseMirror[contenteditable=true]');if(!ed)return 'wait';\
      var t=(ed.innerText||'').trim();\
      if(!t){window.__talosTries=(window.__talosTries||0)+1;if(window.__talosTries<3)return 'wait';ed.focus();document.execCommand('insertText',false,Q);return 'wait';}\
      if(t.replace(/\\s+/g,' ')!==Q.trim().replace(/\\s+/g,' '))return 'ok';\
      var b=Array.from(document.querySelectorAll('button')).find(function(x){return /enviar mensagem|send message/i.test(x.getAttribute('aria-label')||'')});\
      if(!b||b.disabled)return 'wait';b.click();return 'ok';})()
      """
  }

  /// Runs `js` in the active tab of the front browser window when that tab is a new claude.ai chat.
  /// nil: no browser could run it (none running, or scripts turned off).
  private static func runOnNewChat(_ js: String) -> String? {
    let esc = js.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
    for b in YTMusicTab.browsers where !NSRunningApplication.runningApplications(withBundleIdentifier: b.bundle).isEmpty {
      let src = b.safari ? """
        tell application "\(b.app)"
          if (count of windows) = 0 then return "wait"
          set t to current tab of front window
          if (URL of t as text) does not contain "claude.ai/new" then return "wait"
          set r to do JavaScript "\(esc)" in t
          if r is missing value then return "wait"
          return r as text
        end tell
        """ : """
        tell application "\(b.app)"
          if (count of windows) = 0 then return "wait"
          set t to active tab of front window
          if (URL of t as text) does not contain "claude.ai/new" then return "wait"
          set r to execute t javascript "\(esc)"
          if r is missing value then return "wait"
          return r as text
        end tell
        """
      var err: NSDictionary?
      let r = NSAppleScript(source: src)?.executeAndReturnError(&err)
      if err != nil { continue }
      let s = r?.stringValue ?? "wait"
      if s == "wait" { continue }  // maybe it's the other browser's front tab
      return s
    }
    return NSRunningApplication.runningApplications(withBundleIdentifier: "com.google.Chrome").isEmpty
      && NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.Safari").isEmpty ? nil : "wait"
  }
}
