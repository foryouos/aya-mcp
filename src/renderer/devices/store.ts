import { action, makeObservable, observable, runInAction } from 'mobx'
import BaseStore from 'share/renderer/store/BaseStore'
import { IDevice } from 'common/types'
import filter from 'licia/filter'
import concat from 'licia/concat'
import { isRemoteDevice } from './lib/util'
import dataUrl from 'licia/dataUrl'
import isStr from 'licia/isStr'
import find from 'licia/find'

/**
 * 设备列表的结构签名：只有内容变化才更新 MobX 状态，
 * 避免每 5s 一次的对账推送引发无意义的重渲染。
 */
function signatureOf(devices: IDevice[]) {
  const parts: string[] = []
  for (let i = 0, len = devices.length; i < len; i++) {
    const device = devices[i]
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

class Store extends BaseStore {
  filter = ''
  ip = ''
  port = ''
  // 在线设备（主进程推送的快照，离线设备会被直接移除）
  devices: IDevice[] = []
  remoteDevices: IDevice[] = []
  screenshotWeight = 40
  device: IDevice | null = null
  screenshot: string | null = null
  private signature = '\u0000'
  private synced = false
  constructor() {
    super()
    makeObservable(this, {
      ip: observable,
      port: observable,
      devices: observable,
      device: observable,
      remoteDevices: observable,
      filter: observable,
      screenshotWeight: observable,
      screenshot: observable,
      setIp: action,
      setPort: action,
      setFilter: action,
      selectDevice: action,
      updateDevices: action,
      setScreenshotWeight: action,
    })

    this.init()
    this.bindEvent()
  }
  async init() {
    const screenshotWeight: number = await main.getDevicesStore(
      'screenshotWeight'
    )
    if (screenshotWeight) {
      runInAction(() => {
        this.screenshotWeight = screenshotWeight
      })
    }

    // 首屏直接读主进程快照；期间如果已经收到推送，以推送为准
    try {
      const devices: IDevice[] = await main.getDevices()
      if (!this.synced) {
        this.updateDevices(devices)
      }
    } catch {
      // adb 未就绪时保持空列表，等待推送
    }
  }
  setIp(ip: string) {
    this.ip = ip
  }
  setPort(port: string) {
    this.port = port
  }
  setFilter(filter: string) {
    this.filter = filter
  }
  selectDevice(device: IDevice | string | null) {
    if (isStr(device)) {
      const devices: IDevice[] = concat(this.devices, this.remoteDevices)
      device = find(devices, (d) => d.id === device) || null
    }
    if (device && isRemoteDevice(device.id)) {
      const [ip, port] = device.id.split(':')
      this.ip = ip
      this.port = port
    }
    this.device = device

    this.screenshot = null
    // Linux 主板没有 screencap，直接跳过，避免每次选中设备都抛一次错
    if (device && device.platform !== 'linux') {
      main
        .screencap(device.id)
        .then((data) => {
          const url = dataUrl.stringify(data, 'image/png')
          runInAction(() => {
            this.screenshot = url
          })
        })
        .catch(() => {
          // 部分设备截图失败不应影响选中流程
        })
    }
  }
  updateDevices(devices: IDevice[]) {
    const signature = signatureOf(devices)
    if (signature === this.signature) {
      return
    }
    this.signature = signature

    this.devices = filter(devices, (device) => !isRemoteDevice(device.id))
    this.remoteDevices = filter(devices, (device) => isRemoteDevice(device.id))

    // 选中的设备掉线后直接清空，不再保留陈旧的设备对象
    if (this.device) {
      const current = find(devices, (device) => device.id === this.device!.id)
      if (current) {
        this.device = current
      } else {
        this.selectDevice(null)
      }
    }
  }
  setScreenshotWeight(weight: number) {
    this.screenshotWeight = weight
    main.setDevicesStore('screenshotWeight', weight)
  }
  private bindEvent() {
    main.on('devicesChanged', (devices: IDevice[]) => {
      this.synced = true
      this.updateDevices(devices)
    })
  }
}

export default new Store()
