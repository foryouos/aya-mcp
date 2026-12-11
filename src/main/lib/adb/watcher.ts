import { app, powerMonitor } from 'electron'
import { Client, Device } from '@devicefarmer/adbkit'
import log from 'share/common/log'
import * as window from 'share/main/lib/window'
import filter from 'licia/filter'
import sleep from 'licia/sleep'
import trim from 'licia/trim'
import { IDevice } from 'common/types'
import * as server from './server'
import { shell, spawnAdb } from './base'
import { getDevicePlatform } from './platform'
import { createDeviceInfo, getDeviceInfo } from './info'

const logger = log('adbWatcher')

// 前台（有可见窗口）与后台（全部隐藏到托盘）的对账间隔
const FOREGROUND_INTERVAL = 5 * 1000
const BACKGROUND_INTERVAL = 20 * 1000
// 连续失败时的退避上限：adb server 卡死时不至于每秒重试
const MAX_BACKOFF = 30 * 1000
// 设备详情缓存：平台/属性读取只在新增、变化或过期时执行
const INFO_TTL = 5 * 60 * 1000
const INFO_FAIL_TTL = 30 * 1000
// 详情读取并发上限，避免多台设备同时 getProperties 占满 adb
const INFO_CONCURRENCY = 4
// 设备事件抖动合并
const DEBOUNCE = 300
// 设备重启后 sys.boot_completed 的等待上限
const BOOT_WAIT_TIMEOUT = 120 * 1000
// 悬挂 adb 连接的兜底回收间隔
const RECLAIM_INTERVAL = 30 * 1000

/**
 * 兜底回收：清掉对端已关闭（readableEnded）但本端未 destroy 的 adb socket。
 *
 * 这类 socket 在 Windows 上表现为 CloseWait/Bound，是端口耗尽的直接来源。
 * 判据只认 readableEnded，因此不会误杀投屏/日志等仍在传输的 Established
 * 长连接（它们 readableEnded 为 false）。核心泄漏点已改用子进程/带超时的
 * shell，这里只防御未知的 adbkit 调用路径。
 */
function reclaimIdleAdbSockets(): number {
  const handles = (process as any)._getActiveHandles?.() || []
  let reclaimed = 0
  for (const h of handles) {
    if (
      h &&
      h.remotePort === 5037 &&
      h.readableEnded === true &&
      h.destroyed === false &&
      typeof h.destroy === 'function'
    ) {
      try {
        h.destroy()
        reclaimed++
      } catch {
        // ignore
      }
    }
  }
  if (reclaimed) {
    logger.warn(`reclaimed ${reclaimed} idle adb socket(s)`)
  }
  return reclaimed
}

type Tracker = Awaited<ReturnType<Client['trackDevices']>>

interface IReconcileResult {
  devices: IDevice[]
  error: Error | null
}

let client: Client | null = null
let tracker: Tracker | null = null
// 当前在线设备快照（离线设备直接移除，不保留）
let devices: IDevice[] = []
let signature = '\u0000'
let loaded = false
let inFlight: Promise<IReconcileResult> | null = null
// 串行化对账，保证任意时刻只有一个请求真正在跑
let chain: Promise<unknown> = Promise.resolve()
let timer: NodeJS.Timeout | null = null
let debounceTimer: NodeJS.Timeout | null = null
let reclaimTimer: NodeJS.Timeout | null = null
// 连续触发时最多等这么久就必须真正刷新一次，避免被高频事件饿死
let requestStartedAt = 0
let failures = 0
let disposed = false

const infoCache = new Map<string, { info: IDevice; at: number }>()
const failCache = new Map<string, number>()
const bootWaiters: Record<string, Promise<void>> = {}

function hasActiveWindow() {
  return window.getVisibleWins().some((win) => {
    return !win.isDestroyed() && win.isVisible() && !win.isMinimized()
  })
}

function signatureOf(list: IDevice[]) {
  const parts: string[] = []
  for (let i = 0, len = list.length; i < len; i++) {
    const device = list[i]
    parts.push(
      [
        device.id,
        device.type,
        device.name,
        device.serialno,
        device.androidVersion,
        device.sdkVersion,
        device.platform,
        device.distro,
        device.arch,
      ].join('\u0001')
    )
  }
  return parts.join('\u0002')
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const workers: Promise<void>[] = []
  const count = Math.min(limit, items.length)
  for (let i = 0; i < count; i++) {
    workers.push(
      (async () => {
        while (next < items.length) {
          const index = next++
          results[index] = await fn(items[index])
        }
      })()
    )
  }
  await Promise.all(workers)
  return results
}

async function resolveInfo(device: Device, force: boolean): Promise<IDevice> {
  const cached = infoCache.get(device.id)

  if (!force && cached && Date.now() - cached.at < INFO_TTL) {
    return { ...cached.info, type: device.type }
  }

  if (!force) {
    const failedAt = failCache.get(device.id)
    if (failedAt && Date.now() - failedAt < INFO_FAIL_TTL) {
      return cached
        ? { ...cached.info, type: device.type }
        : createDeviceInfo(device)
    }
  }

  if (!client) {
    return createDeviceInfo(device)
  }

  try {
    const info = await getDeviceInfo(device)
    infoCache.set(device.id, { info, at: Date.now() })
    failCache.delete(device.id)
    return info
  } catch (err) {
    logger.warn(
      `read device info failed: ${device.id} ${(err as Error).message}`
    )
    failCache.set(device.id, Date.now())
    // 读不到详情时保留上一次成功的结果，避免设备名/版本瞬间跑空
    return cached
      ? { ...cached.info, type: device.type }
      : createDeviceInfo(device)
  }
}

/**
 * 列出设备。
 *
 * 这里刻意不使用 adbkit 的 client.listDevices()：adbkit 3.x 每次调用都会
 * 新建一条到 adb server(5037) 的 TCP 连接，命令读完后既不 end 也不 destroy
 * 底层 socket（HostDevicesCommand 没有关闭连接）。设备离线/半死时连接会停在
 * CloseWait/Bound 状态无法回收，而本函数由 5 秒定时器反复调用，连接只增不减，
 * 最终吃光 Windows 动态端口池，导致浏览器报 ERR_NO_BUFFER_SPACE。
 *
 * 改用 spawnAdb 子进程执行 `adb devices`：子进程退出时操作系统回收其全部
 * socket，从根上杜绝泄漏。进程里的 adb server 由该命令按需拉起。
 */
async function listDevices(): Promise<Device[]> {
  const { stdout, stderr } = await spawnAdb(['devices'])
  // adb 偶尔把设备列表写到 stderr，或输出为空但 adb server 正在重启；
  // 合并两路输出解析，只有完全没有 "List of devices" 头时才当作失败。
  const text = `${stdout}\n${stderr}`
  if (!/List of devices attached/i.test(text)) {
    throw new Error('adb devices failed')
  }

  const result: Device[] = []
  text.split(/\r?\n/).forEach((line) => {
    const fields = trim(line).split(/\s+/)
    if (fields.length < 2) {
      return
    }
    const [id, type] = fields
    if (type === 'device' || type === 'offline' || type === 'emulator') {
      result.push({ id, type })
    }
  })
  return result
}

async function reconcile(force: boolean): Promise<IDevice[]> {
  if (!client || disposed) {
    return devices.slice()
  }

  const raw = await listDevices()
  const online = filter(raw, (device: Device) => {
    return device.type === 'device' || device.type === 'emulator'
  })

  return mapLimit(online, INFO_CONCURRENCY, (device) =>
    resolveInfo(device, force)
  )
}

function apply(next: IDevice[]) {
  const nextSignature = signatureOf(next)
  if (nextSignature === signature) {
    return
  }
  signature = nextSignature
  devices = next

  // 清理已消失设备的缓存，长期运行不会无限增长
  const alive: Record<string, boolean> = {}
  for (let i = 0, len = next.length; i < len; i++) {
    alive[next[i].id] = true
  }
  infoCache.forEach((_, id) => {
    if (!alive[id]) {
      infoCache.delete(id)
    }
  })
  failCache.forEach((_, id) => {
    if (!alive[id]) {
      failCache.delete(id)
    }
  })

  logger.info(`devices changed: ${next.length}`)
  window.sendAll('devicesChanged', next)
  // 兼容旧订阅者（投屏、AVD、应用列表）
  window.sendAll('changeDevice')
}

function run(force: boolean): Promise<IReconcileResult> {
  if (!client || disposed) {
    return Promise.resolve({ devices: devices.slice(), error: null })
  }

  // 已经在跑的对账直接复用；手动刷新则排在它后面再跑一次
  if (inFlight && !force) {
    return inFlight
  }

  const task = chain
    .then(() => reconcile(force))
    .then((next) => {
      failures = 0
      loaded = true
      apply(next)
      return { devices: devices.slice(), error: null }
    })
    .catch((err) => {
      failures++
      const error = err instanceof Error ? err : new Error(String(err))
      logger.warn(`reconcile failed: ${error.message}`)
      // 失败时保留上次快照，界面不清空
      return { devices: devices.slice(), error }
    })

  chain = task
  inFlight = task
  task.finally(() => {
    if (inFlight === task) {
      inFlight = null
    }
  })

  return task
}

function scheduleNext() {
  if (disposed) {
    return
  }
  if (timer) {
    clearTimeout(timer)
  }

  const interval = hasActiveWindow()
    ? FOREGROUND_INTERVAL
    : BACKGROUND_INTERVAL
  const delay = Math.min(interval * Math.pow(2, failures), MAX_BACKOFF)

  timer = setTimeout(() => {
    timer = null
    run(false).finally(() => scheduleNext())
  }, delay)
}

/**
 * 事件驱动的合并刷新。设备插拔、窗口聚焦、系统唤醒都走这里，
 * 300ms 内的多次触发只保留一次实际对账。
 */
export function requestRefresh(reason = 'event') {
  if (disposed) {
    return
  }

  const now = Date.now()
  if (!debounceTimer) {
    requestStartedAt = now
  }
  if (debounceTimer) {
    clearTimeout(debounceTimer)
  }

  // 事件密集时（插拔 + 焦点 + tracker 同时到达）合并，但最多延后 1s
  const delay = now - requestStartedAt > 1000 ? 0 : DEBOUNCE
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    requestStartedAt = 0
    logger.debug(`refresh: ${reason}`)
    run(false)
  }, delay)
}

/** 渲染进程主动读取：首次调用等待一次对账，之后直接返回缓存 */
export async function getDevices(): Promise<IDevice[]> {
  if (!loaded) {
    const result = await run(false)
    return result.devices
  }
  return devices.slice()
}

/**
 * 手动刷新：忽略详情缓存，返回最新快照。
 * 失败时向上抛错，让界面如实提示，而不是显示"已刷新"。
 */
export async function refreshDevices(): Promise<IDevice[]> {
  const result = await run(true)
  if (result.error) {
    throw result.error
  }
  return result.devices
}

async function waitForBoot(deviceId: string) {
  try {
    const platform = await getDevicePlatform(deviceId)
    if (platform.platform !== 'android') {
      return
    }
  } catch {
    // 探测失败按 Android 处理
  }

  const deadline = Date.now() + BOOT_WAIT_TIMEOUT
  while (Date.now() < deadline && !disposed) {
    try {
      const result = await shell(deviceId, 'getprop sys.boot_completed', 5000)
      if (trim(result) === '1') {
        logger.info('device boot completed', deviceId)
        return
      }
    } catch {
      // 设备还在启动，命令不可用时忽略
    }
    await sleep(2000)
  }
  if (!disposed) {
    logger.warn('wait device boot timeout', deviceId)
  }
}

/**
 * 设备重启时 adb 很快就会 online，但系统服务还没起来，此时读取属性/刷新
 * 应用列表必然失败。这里只在后台等待，不阻塞设备列表的推送。
 */
function ensureBootReady(deviceId: string) {
  if (!bootWaiters[deviceId]) {
    bootWaiters[deviceId] = waitForBoot(deviceId).finally(() => {
      delete bootWaiters[deviceId]
    })
  }
  return bootWaiters[deviceId]
}

function onDeviceChange(device?: Device) {
  if (disposed) {
    return
  }
  logger.info('device change')
  // 设备重启/断开后，设备端 AYA 服务的 socket 可能是半开的，
  // 主动断掉，让下一次请求重新建连并重新拉起设备端服务
  server.resetAyaClients()
  failures = 0
  requestRefresh('device-change')

  // 只有真正在线的设备才需要等系统启动完成，离线/未授权立即刷新列表
  if (device && (device.type === 'device' || device.type === 'emulator')) {
    const id = device.id
    ensureBootReady(id).then(() => {
      if (disposed) {
        return
      }
      // 启动期间读属性可能失败，启动完成后允许重新读取
      failCache.delete(id)
      requestRefresh('boot-ready')
      window.sendAll('changeDevice')
    })
  }
}

async function track() {
  if (disposed || !client) {
    return
  }
  logger.info('track devices')
  try {
    const nextTracker = await client.trackDevices()
    tracker = nextTracker
    nextTracker.on('add', (device: Device) => onDeviceChange(device))
    nextTracker.on('change', (device: Device) => onDeviceChange(device))
    nextTracker.on('remove', () => onDeviceChange())
    nextTracker.on('error', () => {
      logger.error('tracker error')
    })
    nextTracker.on('end', () => {
      logger.info('tracker end')
      tracker = null
      if (disposed) {
        return
      }
      setTimeout(() => track(), 2000)
    })
    // adb 就绪后主动对账一次，兜底启动早期失败的查询
    requestRefresh('tracker-ready')
  } catch (err) {
    logger.error('track error', err)
    if (disposed) {
      return
    }
    // adb server 可能尚未启动（冷启动），等待后重试
    setTimeout(() => track(), 2000)
  }
}

export function init(c: Client) {
  client = c
  disposed = false

  app.on('will-quit', dispose)
  powerMonitor.on('resume', () => {
    logger.info('system resume')
    server.resetAyaClients()
    failures = 0
    requestRefresh('resume')
  })
  // 用户切回窗口时立即校正一次，避免看到托盘期间的旧列表
  app.on('browser-window-focus', () => {
    requestRefresh('focus')
  })

  track()
  run(false).finally(() => scheduleNext())

  // 兜底回收悬挂 adb 连接；unref 避免阻止进程退出
  reclaimTimer = setInterval(() => {
    if (!disposed) {
      reclaimIdleAdbSockets()
    }
  }, RECLAIM_INTERVAL)
  if (typeof reclaimTimer.unref === 'function') {
    reclaimTimer.unref()
  }
}

export function dispose() {
  if (disposed) {
    return
  }
  disposed = true

  if (timer) {
    clearTimeout(timer)
    timer = null
  }
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  if (reclaimTimer) {
    clearInterval(reclaimTimer)
    reclaimTimer = null
  }
  // 退出时清掉所有已悬挂的 adb 连接，确保端口立即释放
  reclaimIdleAdbSockets()
  if (tracker) {
    try {
      tracker.end()
    } catch {
      // ignore
    }
    tracker = null
  }
  for (const id of Object.keys(bootWaiters)) {
    delete bootWaiters[id]
  }
  infoCache.clear()
  failCache.clear()
  client = null
}
