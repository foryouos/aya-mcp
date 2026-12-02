import memoize from 'licia/memoize'
import FileStore from 'licia/FileStore'
import { getUserDataPath } from 'share/main/lib/util'

export const getMainStore = memoize(function () {
  return new FileStore(getUserDataPath('data/main.json'), {})
})

export const getScreencastStore = memoize(function () {
  return new FileStore(getUserDataPath('data/screencast.json'), {
    settings: {},
    alwaysOnTop: false,
  })
})

export const getDevicesStore = memoize(function () {
  const store = new FileStore(getUserDataPath('data/devices.json'), {})
  // 历史版本会把已配对的远程设备持久化并在列表里显示为离线行；
  // 现在离线设备直接从列表移除，这批历史记录已经没有用处，启动时清理
  if (store.get('remoteDevices') !== undefined) {
    store.remove('remoteDevices')
  }
  return store
})

export const getSettingsStore = memoize(function () {
  return new FileStore(getUserDataPath('data/settings.json'), {
    language: 'system',
    theme: 'system',
    useNativeTitlebar: false,
    adbPath: '',
    killAdbWhenExit: false,
    mcpEnabled: false,
    mcpPort: 7788,
    mcpToken: '',
    mcpAllowWrite: false,
    mcpLan: false,
    serialPath: '',
    serialBaudRate: 115200,
    serialMaxLines: 200000,
  })
})
