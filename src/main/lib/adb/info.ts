import { Device } from '@devicefarmer/adbkit'
import androidDeviceList from 'android-device-list'
import filter from 'licia/filter'
import isEmpty from 'licia/isEmpty'
import types from 'licia/types'
import { IDevice } from 'common/types'
import { shell } from './base'
import { getDevicePlatform } from './platform'

/**
 * 设备型号的市场名：优先取厂商自定义属性，其次按 device/model 反查机型库。
 * Linux 主板没有 getprop，device 字段为空，直接返回空串。
 */
export function getMarketName(properties: types.PlainObj<string>) {
  const keys = [
    // Oppo
    'ro.oppo.market.name',
    // Huawei, Honor
    'ro.config.marketing_name',
    // OnePlus, Realme
    'ro.vendor.oplus.market.enname',
    // Vivo
    'ro.vivo.market.name',
    // Xiaomi, Redmi
    'ro.product.marketname',
    // Asus
    'ro.asus.product.mkt_name',
  ]
  for (let i = 0, len = keys.length; i < len; i++) {
    const key = keys[i]
    if (properties[key]) {
      return properties[key]
    }
  }

  const device = properties['ro.product.device']
  const model = properties['ro.product.model']

  // Linux 主板没有 getprop，两个字段都是 undefined；
  // android-device-list 对非字符串入参会直接抛 TypeError
  if (!device) {
    return ''
  }

  let marketName = ''

  const devices: any[] = androidDeviceList.getDevicesByDeviceId(device)
  if (!isEmpty(devices)) {
    const deviceFilter = filter(devices, (device) => device.model === model)
    if (!isEmpty(deviceFilter)) {
      marketName = deviceFilter[0].name
    } else {
      marketName = devices[0].name
    }
  }

  return marketName
}

/** 读不到详情时的兜底数据，保证设备至少以 serial 出现在列表里 */
export function createDeviceInfo(device: Device): IDevice {
  return {
    id: device.id,
    type: device.type,
    serialno: '',
    name: device.id,
    androidVersion: '',
    sdkVersion: '',
    platform: 'android',
    distro: '',
    arch: '',
  }
}

// getprop 每行形如 [ro.product.model]: [Pixel 8]，与 adbkit getProperties 的输出一致
const RE_KEYVAL = /^\[([\s\S]*?)\]: \[([\s\S]*?)\]\r?$/gm

function parseProperties(text: string): types.PlainObj<string> {
  const properties: types.PlainObj<string> = {}
  let match: RegExpExecArray | null
  RE_KEYVAL.lastIndex = 0
  while ((match = RE_KEYVAL.exec(text))) {
    properties[match[1]] = match[2]
  }
  return properties
}

/**
 * 单台设备的完整信息。会在设备刚接入、属性缓存过期或手动刷新时调用，
 * 因此保持"单台失败只影响单台"，由调用方决定降级策略。
 *
 * 属性读取走 shell()（带超时 + socket.destroy），不再用 adbkit 的
 * getProperties()：后者每次新建的连接不主动关闭，设备异常时会泄漏 socket。
 */
export async function getDeviceInfo(device: Device): Promise<IDevice> {
  const info = createDeviceInfo(device)

  const platform = await getDevicePlatform(device.id)
  info.platform = platform.platform
  info.distro = platform.distro
  info.arch = platform.arch

  if (platform.platform === 'linux') {
    // Linux 主板没有 getprop：名称/序列号改用发行版信息与主机名
    info.name = platform.name || device.id
    info.serialno = platform.hostname || ''
    return info
  }

  const raw = await shell(device.id, 'getprop', 10 * 1000)
  const properties = parseProperties(raw)
  let name = `${properties['ro.product.manufacturer'] || ''} ${properties['ro.product.model'] || ''}`.trim()
  const marketName = getMarketName(properties)
  if (marketName) {
    name = marketName
  }

  info.name = name || device.id
  info.serialno = properties['ro.serialno'] || ''
  info.androidVersion = properties['ro.build.version.release'] || ''
  info.sdkVersion = properties['ro.build.version.sdk'] || ''
  return info
}
