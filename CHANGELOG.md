## v2.2.1 (11 Dec 2026)

* fix: device-list reconciliation no longer leaks one TCP connection to the local adb server every 5 seconds; `adb devices` now runs in a short-lived child process, so its socket is reclaimed when the process exits instead of accumulating in `Bound`/`CLOSE_WAIT` and exhausting the Windows ephemeral port pool
* fix: device details are read with the timeout-guarded shell path instead of adbkit `getProperties()`, whose connection was never explicitly closed; hung queries are now destroyed on timeout
* fix: a periodic safety net reclaims idle adb sockets that the peer already closed, without touching healthy streaming connections such as screencast and logcat
* fix: a long-running AYA session with MCP enabled no longer starves Chrome of ephemeral ports (`ERR_NO_BUFFER_SPACE` / `WSAENOBUFS`); exiting AYA is no longer required to recover the network

## v2.2.0 (2 Dec 2026)

* feat: the device list refreshes itself: adb track-devices events plus a lightweight reconciliation (5s while any window is visible, 20s when everything is hidden to the tray), so unplugged or replaced devices disappear without pressing refresh
* feat: disconnected devices are removed from the list instead of lingering as offline rows; the old `devices.json` remote-device history is cleaned up on startup
* fix: an offline device could keep the list stale for up to 2 minutes — waiting for `sys.boot_completed` is now a background task and no longer blocks the change notification
* fix: the device manager no longer depends on the main window being alive; its refresh button performs a real refresh and reports failures instead of always showing success
* perf: device details are cached for 5 minutes and only re-read for new or changed devices; reconciliations are single-flight with a 3s timeout and exponential backoff, and unchanged snapshots are not broadcast
* fix: the overview panel follows the selected device, and remote-controller keys no longer raise unhandled errors when a device goes offline

## v2.1.9 (24 Nov 2026)

* feat: serial search now locates matches instead of filtering the log: the full log stays visible, the nearest match is focused automatically, and previous/next (or Enter) navigation walks through hits with the active line, nearby context and line numbers highlighted
* feat: matches older than the local buffer load surrounding lines from the full main-process buffer, with a banner showing the located line and a shortcut back to live logs
* fix: serial text selection is limited to the message column (line number, time and source badge are excluded); mouse down stops auto-follow and hides overlays so dragging is no longer interrupted
* feat: serial context menu adds copy current line, copy visible lines and copy all, with selection validated against the log container
* feat: logcat context menu adds copy full entry, full tag and full package, bypassing ellipsis truncation; pressing the mouse disables virtual-list auto-scroll while selecting

## v2.1.8 (5 Nov 2026)

* feat: screencast mirrors up to 6 devices side by side in one window, with an equal grid layout and a spotlight layout that enlarges one device while the others keep streaming in a sidebar; switching focus only touches CSS, so playback is never interrupted
* feat: the screencast toolbar gains "add device" (double-click a device to cast it directly) and a layout toggle; power / volume / back / screenshot / recording now apply to the active tile
* feat: only the focused device plays audio; the rest keep decoding but drop their samples, so switching focus takes effect immediately without restarting the session
* feat: a device that goes offline is removed from the grid after a 3 second confirmation, and the window closes when the last one is gone
* feat: 3 or more devices automatically drop to `max_size=1024` / `max_fps=30` to keep hardware decoders within budget
* feat: `aya_cast_window` accepts `deviceIds` and gains `add` / `remove` / `focus` / `layout` actions
* fix: the preload socket wrapper was missing `off` / `destroy` / `isDestroyed`, so sockets were never actually destroyed on teardown and repeated cast cycles leaked them
* fix: control messages (touch / key) written to a dead socket produced a flood of unhandled `ECONNABORTED` rejections
* fix: "video stalled" no longer fires for a screen that is simply static or turned off (threshold raised to 60s and downgraded to a small corner icon); the client asks the encoder for a key frame first
* fix: video fills the tile with `object-fit: contain` instead of being capped by `max-width`, so low resolution devices are no longer rendered small
* fix: screencast start failures (reverse tunnel, listen, jar push) are surfaced immediately instead of leaving the window waiting for the 20s first-frame timeout
* fix: writing to a closed control socket no longer throws, and the device is reported offline right away instead of after a timeout
* chore: verified on RK3576 / RK3562 with 3 devices casting simultaneously

## v2.1.7 (4 Nov 2026)

* feat: new Service view in the apps panel: lists every service registered with servicemanager and hwservicemanager, filterable by HAL / Java / Vendor, plus a process view that groups services by host PID and shows process-level SELinux / RSS / service count
* feat: service detail shows `dumpsys` output, `/proc` info (cmdline, fds, init rc) and binder topology, with one click `debuggerd` stack and `atrace` capture
* fix: service list now resolves PIDs for HIDL HALs (process names come from `ps`, since `/proc/<pid>/comm` is denied for other SELinux domains), understands both HIDL and AIDL `lshal` formats, and no longer reports `android.frameworks.*` AIDL services as plain native binders
* fix: performance FPS no longer sticks at 0: SurfaceFlinger latency is a ring buffer that mixes in frames from minutes ago, so only the trailing continuous run is used and `/proc/uptime` decides whether the last frame is fresh
* feat: the performance panel shows NPU load (RK `rknpu` debugfs: per-core load and current frequency) on boards that have one
* fix: screencast no longer reports "video stalled" while frames are still being rendered (frame timing now comes from `requestVideoFrameCallback`), clears the warning once frames resume, and shows it as a corner badge instead of a full-screen overlay that pushed the video aside
* chore: verified on RK3576 / Android 14

## v2.1.6 (3 Nov 2026)

* fix: app list no longer stays stuck on loading after a device reboot: adb shell / RPC / connect all have timeouts, half-open sockets are torn down, and a device change resets every cached connection
* perf: device-side package cache is persisted to `/data/local/tmp/aya/icons/index.json`, so a reboot no longer re-parses every APK resource table (first load 60s+ -> 1-2s)
* perf: `getPackageInfos` parses packages with a shared 4-thread pool instead of a per-batch pool, and request/response logs are truncated so logcat writes stop dominating each batch
* perf: icon HTTP server sends `ETag` / `Cache-Control`, so repeated renders reuse cached icons through 304 instead of re-downloading
* perf: host caches `am get-current-user` / `dumpsys diskstats` / file server port, and builds icon URLs synchronously
* feat: app list retries automatically with exponential backoff while a device reboots, showing "waiting for device" instead of a red error
* feat: after a device change AYA waits for `sys.boot_completed` before telling panels to refresh, so the first load succeeds
* feat: screencast shows a retry prompt when the video stream stops producing frames for 15s
* feat: adb shell output gets syntax highlighting (paths, hex values, resolutions, status keywords, numbers); output containing escape sequences, backspaces or carriage returns is passed through unchanged, so `top`, `vi` and other full-screen programs keep working; toggle in settings
* feat: terminal quick commands are grouped into system / display / audio / GPIO / performance / storage / debug
* fix: screencast fully releases sockets / decoders / the device-side scrcpy process on close, and window teardown stops the device process from the main process
* fix: device-side screenshots recycle Bitmaps and close HardwareBuffers, so `aya_screencap` no longer slows down during long sessions
* fix: device-side service uses a bounded connection pool, a 5 minute idle timeout and a shared worker pool, keeping the thread count flat
* chore: verified on RK3576 / Android 14 with 100+ screenshots, 45 UI dumps, 30 package listings and 11 screencast cycles with zero failures; a device reboot recovers automatically in about 19s

## v2.1.5 (28 Oct 2026)

* feat: support Linux industrial boards over adb (RK3568/RK3576 on Debian, Ubuntu, Buildroot, Yocto): platform auto-detection, device list shows distro/arch instead of `undefined undefined`
* feat: overview, process and performance panels adapted for Linux (`/proc/device-tree`, `ps -eo`, `/sys/class/thermal`, `df -k`)
* feat: new Linux log backend (`journalctl -o json`, falling back to `dmesg`) wired into the log panel plus `aya_logcat` / `aya_logcat_wait`
* feat: Android-only panels (apps, layout, screenshot, webview) are hidden and their MCP tools return `NOT_SUPPORTED` with a reason instead of timing out
* fix: the device-side service (`aya.dex` + `app_process`) is rejected on Linux, removing a 10s stall on every related call
* fix: `getMarketName` no longer throws when `ro.product.device` is missing; `getTopPackage` / `getFileUrl` no longer raise uncaught errors
* chore: verified on RK3568 / Ubuntu 22.04.5 LTS / kernel 5.10.160 (aarch64, root)

## v2.1.4 (27 Oct 2026)

* feat: dedicated software update window with version comparison, release notes, download progress and one click install
* feat: check for updates silently in the background on every startup, remind through an in-app card when the main window is visible or a system notification when it is hidden in the tray
* feat: download the installer inside the app with live progress and cancel support, partial files are cleaned up
* fix: broadcast update state to every window instead of only the main window, so the update page always shows the current result
* fix: report timeout and GitHub rate limit errors separately instead of a generic check failure

## v2.1.3 (27 Oct 2026)

* perf: aya_tap / aya_swipe / aya_key inject through the resident UiAutomation instead of `adb shell input`, cutting a single action from 200-400ms to tens of milliseconds (falls back to shell input automatically)
* feat: aya_text uses ACTION_SET_TEXT, so Chinese and emoji are written verbatim and no longer rewritten by Gboard/Sogou IMEs
* perf: aya_screencap scales and JPEG-encodes on the device, returning 1/5-1/10 of the previous PNG payload
* perf: aya_screencap no longer re-encodes the JPEG on the host (measured net gain ~7ms per screenshot on RK3576)
* feat: aya_tap accepts pressMs (default 20) to control the down/up interval
* feat: aya_ui_dump accepts an experimental deviceCrop option to push node cropping to the device (~10% faster, ~30% smaller payload); the cropped tree is sparse and must not be used for follow-up locating
* feat: aya_ui_watch subscribes to accessibility events (merged in an 80ms window); aya_wait_for is event-driven and reports mode/eventsSeen
* docs: website rebuilt with a new design system, a light glass hero and an animated Android device visual
* chore: aya.dex rebuilt, tool count 72 -> 73

## v2.1.2 (24 Oct 2026)

* feat: aya_batch gains a gesture step, so waking the player controls and dragging/tapping a control happen in one injected event stream instead of two round trips
* feat: aya_gesture accepts several down/up groups in one stream (tap to wake, then drag or tap the target)
* feat: unify mcp tool results with timing/cost/retryable/snapshot/suggestedNextCall
* feat: aya_cast_window accepts deviceId and pins the mirror window to that device
* perf: lower default node budget of aya_ui_dump (300 to 100) and aya_wait_for (40 to 20)
* fix: match short resource ids so aya_tap accepts "btnLock" for "com.foo:id/btnLock"
* fix: clip node bounds to the parent container, scrolling list children no longer report inverted coordinates
* fix: merge nodes from every window so status bar and ime controls are reachable
* feat: aya_ui_dump visibleOnly filters off screen nodes, reports invisibleTotal and hidden
* feat: aya_long_press for long press by coordinates or resource id
* feat: aya_gesture injects a full down/move/up event stream through UiAutomation, supports holding before dragging and dumping the tree while held
* feat: locate failures report nearMatches, visibility and snapshot age instead of a bare NO_MATCH
* perf: aya_wait_for ignores invisible nodes by default, waiting for a loading overlay to disappear is more reliable

## v2.1.1 (23 Oct 2026)

* fix: check update failed on packaged build, read releases from github api instead of latest.yml
* feat: pick newest release by version and ignore test tags like x.y.z.Test

## v2.1.0 (23 Oct 2026)

* feat: serial port debugging panel
* feat: detect bootloader, kernel and android stages in serial log
* feat: send raw data with configurable newline
* feat: mcp server with serial tools

## v1.14.2 (28 Nov 2025)

* fix: application icon display error [#151](https://github.com/liriliri/aya/issues/151)

## v1.14.1 (28 Nov 2025)

* fix: native titlebar not working for some windows
* fix: disable linux spell checker dict download [#150](https://github.com/liriliri/aya/issues/150)
* fix: windows font blur on low resolution displays [#97](https://github.com/liriliri/aya/issues/97)

## v1.14.0 (21 Nov 2025)

* feat: show file transfer
* feat: download and upload folder
* feat: file preview
* feat: support spanish [#135](https://github.com/liriliri/aya/pull/135)
* perf: faster loading of application list

## v1.13.0 (9 Oct 2025)

* feat: show storage usage in application list view [#73](https://github.com/liriliri/aya/issues/73)
* feat: optimize file path bar
* feat: add more mouse action to screencast [#124](https://github.com/liriliri/aya/pull/124)
* feat: support brazilian portuguese [#118](https://github.com/liriliri/aya/pull/118)

## v1.12.2 (30 Jul 2025)

* fix: macOS app is damaged

## v1.12.1 (12 Jun 2025)

* fix: stay awake when screencasting [#95](https://github.com/liriliri/aya/issues/95)
* fix: root detection

## v1.12.0 (7 Jun 2025)

* feat: show enabled status in application list mode [#90](https://github.com/liriliri/aya/issues/90)
* feat: support viewing the /data/ directory [#89](https://github.com/liriliri/aya/issues/89)
* feat: support ANDROID_AVD_HOME env variable [#87](https://github.com/liriliri/aya/issues/87)
* fix: android 15 fps not working

## v1.11.0 (27 May 2025)

* feat: avd manager stop avd
* feat: avd manager wipe data
* feat: restart adb server
* feat: pair new device
* fix: window position on multi-display desktop [#84](https://github.com/liriliri/aya/issues/84)
* fix: get packages in multi-user scenarios [#79](https://github.com/liriliri/aya/issues/79)

## v1.10.0 (19 May 2025)

* feat: AVD manager
* fix: screencast app switch button
* fix: screencast key mapping [#80](https://github.com/liriliri/aya/issues/80)

## v1.9.0 (14 May 2025)

* feat: optimize the shell panel ui
* feat: screencast clipboard sync
* feat: start wireless mode
* feat: show serialno in device manager
* feat: device manager screenshot

## v1.8.0 (7 May 2025)

* feat: use native titlebar [#68](https://github.com/liriliri/aya/issues/68)
* feat: screen recording [#51](https://github.com/liriliri/aya/issues/51)
* feat: support opening apk file

## v1.7.1 (3 May 2025)

* fix: quit shortcut [#61](https://github.com/liriliri/aya/issues/61)
* fix: russian missing translation [#63](https://github.com/liriliri/aya/pull/63)
* fix: table header rendering error when resized

## v1.7.0 (17 Apr 2025)

* feat: webview use local inspector
* feat: scrcpy input text
* feat: support macos intel chip [#59](https://github.com/liriliri/aya/issues/59)

## v1.6.0 (9 Apr 2025)

* feat: adjust theme color scheme
* feat: support french [#56](https://github.com/liriliri/aya/pull/56)
* feat: keep remote devices history [#47](https://github.com/liriliri/aya/issues/47)

## v1.5.0 (30 Mar 2025)

* feat: layout xpath
* feat: check for updates

## v1.4.0 (27 Mar 2025)

* feat: layout screenshot zoom in and zoom out
* feat: layout tree expand all and collapse all
* fix: screenshot unable to enlarged beyond the border 

## v1.3.0 (24 Mar 2025)

* feat: layout inspector [#22](https://github.com/liriliri/aya/issues/22)
* feat: restart as root button

## v1.2.0 (15 Mar 2025)

* feat: kill adb when exit [#49](https://github.com/liriliri/aya/issues/49)
* feat: remote controller [#50](https://github.com/liriliri/aya/issues/50)
* feat: port forwarding and reversing manager
* feat: open adb cli

## v1.1.0 (3 Mar 2025)

* feat: standalone window for device manager
* feat: suppport zh-TW [#46](https://github.com/liriliri/aya/issues/46)
* feat: some style modifications

## v1.0.0 (20 Feb 2025)

* feat: screencast video bit rate and max size settings [#44](https://github.com/liriliri/aya/issues/44)
* feat: screencast window always on top
* feat: application list view
* feat: shell paste [#43](https://github.com/liriliri/aya/issues/43)
* fix: webview inspect not working

## v0.7.1 (14 Feb 2025)

* fix: application empty list if storage stats not available
* perf: logcat improve performance

## v0.7.0 (11 Feb 2025)

* feat: file show permissions
* feat: screencast drop apk to install
* feat: application show app, data and cache size

## v0.6.1 (6 Feb 2025)

* fix: screencast not working on windows [#37](https://github.com/liriliri/aya/issues/37)

## v0.6.0 (2 Feb 2025)

* feat: screencast capture screenshot
* feat: screencast fullscreen
* feat: screencast mouse wheel
* feat: screencast keyboard
* feat: screencast toggle device screen

## v0.5.0 (28 Jan 2025)

* feat: support screen mirror, implemented based on scrcpy

## v0.4.1 (21 Jan 2025)

* fix: main window cannot be opened on windows [#5](https://github.com/liriliri/aya/issues/5)

## v0.4.0 (17 Jan 2025)

* feat: support multiple shells
* feat: add shell shortcuts
* feat: shell reconnection
* feat: device manager
* feat: connect and disconnect devices wirelessly
* fix: not able to select the same model phone 

## v0.3.0 (14 Jan 2025)

* feat: file explorer [#2](https://github.com/liriliri/aya/issues/2)
* feat: add terminal to view logs
* feat: support russian [#14](https://github.com/liriliri/aya/pull/14)
* fix: logcat dark mode color
* fix: global error handling
* fix: modal i18n
* fix: vivo, xiaomi market name

## v0.2.0 (3 Jan 2025)

* feat: show kernel version
* feat: show wifi, ip and mac
* feat: show override resolution
* feat: show application signature md5
* feat: font adjust
* feat: add refresh devices button
* feat: support turkish [#6](https://github.com/liriliri/aya/pull/6)
* feat: support arabic [#9](https://github.com/liriliri/aya/pull/9)

## v0.1.1 (28 Dec 2024)

* fix: overview screen
* fix: oneplus market name
* fix: fps android 14
* fix: windows dll not found
* fix: scrollbar invisible
* fix: windows unable to change installation directory

## v0.1.0 (16 Dec 2024)

Initial release.
