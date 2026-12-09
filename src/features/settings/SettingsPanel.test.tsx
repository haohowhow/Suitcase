import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { AppSettings } from '../../types/backend'
import { SettingsPanel } from './SettingsPanel'

const SETTINGS: AppSettings = {
  cacheMode: 'memory',
  cacheTtlMinutes: 15,
  fileScanConcurrency: 128,
  cachedItems: 0,
  cacheDiskBytes: 0,
  savedEmail: null,
  downloadDirectory: 'C:\\Users\\Test\\Downloads',
  askDownloadLocation: true,
  workDirectory: 'C:\\Users\\Test\\AppData\\Suitcase',
  pendingWorkDirectory: null,
  pendingWorkDirectoryMove: false,
  workDirectoryMigrationFailed: false,
  logLevel: 'info',
  logRetentionDays: 14,
  logMaxFileSizeMb: 10,
  logFiles: 2,
  logDiskBytes: 2048,
  autoRetryNetworkErrors: false,
  networkRetryLimit: 8,
  networkRetryIntervalSeconds: 5,
  language: 'system',
  reduceMotion: false,
  density: 'standard',
  launchAtLogin: false,
  closeToTray: true,
  nativeSyncBackgroundRequired: false,
  minimizeToTray: false,
  confirmQuitWithTransfers: true,
  uploadConcurrency: 2,
  downloadConcurrency: 3,
  defaultSplitPartMib: 64,
  autoSplitThresholdMib: 512,
  downloadConflictStrategy: 'rename',
  openFolderAfterDownload: false,
  verifyHashAfterDownload: true,
  keepFailedPartDays: 3,
  globalBandwidthLimitKbps: 0,
  perTaskBandwidthLimitKbps: 0,
  bandwidthMode: 'full',
  notifyOnComplete: true,
  notifySound: false,
  trayBadge: true,
  floatingWindowEnabled: false,
  floatingWindowPrompted: false,
  floatingWindowCompactEnabled: true,
  floatingWindowClickToggleEnabled: true,
  floatingWindowDoubleClickOpenEnabled: true,
  linkDefaultKind: 'download',
  linkDefaultExpireDays: 0,
  linkDefaultRequirePassword: false,
  idleAutoLogoutMinutes: 0,
  downloadHistoryKeepDays: 30,
  downloadHistoryKeepCount: 500,
}

function renderSettings(overrides: Partial<Parameters<typeof SettingsPanel>[0]> = {}) {
  const props: Parameters<typeof SettingsPanel>[0] = {
    settings: SETTINGS,
    loading: false,
    busy: false,
    error: '',
    downloadError: '',
    onCacheModeChange: vi.fn(),
    onCacheTtlChange: vi.fn(),
    onFileScanConcurrencyChange: vi.fn(),
    onLoggingSettingsChange: vi.fn(),
    onTransferSettingsChange: vi.fn(),
    onDownloadSettingsChange: vi.fn(),
    onBrowseDownloadDirectory: vi.fn(async () => null),
    onBrowseWorkDirectory: vi.fn(async () => null),
    onWorkDirectoryChange: vi.fn(),
    onClearCache: vi.fn(),
    onClearLogs: vi.fn(),
    onForgetLogin: vi.fn(),
    ...overrides,
  }
  render(<SettingsPanel {...props} />)
  return props
}

describe('SettingsPanel download preferences', () => {
  it('saves a manually entered default directory', async () => {
    const user = userEvent.setup()
    const props = renderSettings()
    await user.click(screen.getByRole('tab', { name: '下载' }))
    const input = screen.getByRole('textbox', { name: '默认下载位置' })

    await user.clear(input)
    await user.type(input, 'D:\\Koofr Downloads')
    await user.click(screen.getByRole('button', { name: '保存下载路径' }))

    expect(props.onDownloadSettingsChange).toHaveBeenCalledWith('D:\\Koofr Downloads', true)
  })

  it('saves the directory returned by the folder picker', async () => {
    const user = userEvent.setup()
    const onDownloadSettingsChange = vi.fn()
    renderSettings({
      onBrowseDownloadDirectory: vi.fn(async () => 'D:\\Selected Downloads'),
      onDownloadSettingsChange,
    })
    await user.click(screen.getByRole('tab', { name: '下载' }))

    await user.click(screen.getByRole('button', { name: '选择默认下载文件夹' }))

    expect(onDownloadSettingsChange).toHaveBeenCalledWith('D:\\Selected Downloads', true)
  })

  it('associates a download path error with the path input', async () => {
    const user = userEvent.setup()
    renderSettings({ downloadError: '请选择一个已有的文件夹。' })
    await user.click(screen.getByRole('tab', { name: '下载' }))

    const input = screen.getByRole('textbox', { name: '默认下载位置' })
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.getAttribute('aria-describedby')).toBe('settings-download-error')
    expect(screen.getByRole('alert').textContent).toContain('请选择一个已有的文件夹。')
  })
})

describe('SettingsPanel storage and diagnostics', () => {
  it('schedules a selected work directory with a complete migration', async () => {
    const user = userEvent.setup()
    const onWorkDirectoryChange = vi.fn()
    renderSettings({
      onBrowseWorkDirectory: vi.fn(async () => 'D:\\Koofr Work'),
      onWorkDirectoryChange,
    })
    await user.click(screen.getByRole('tab', { name: '存储与日志' }))

    await user.click(screen.getByRole('button', { name: '选择应用数据文件夹' }))
    await user.click(screen.getByRole('button', { name: '保存数据位置' }))

    expect(onWorkDirectoryChange).toHaveBeenCalledWith('D:\\Koofr Work', true)
  })

  it('can leave the previous work directory in place', async () => {
    const user = userEvent.setup()
    const onWorkDirectoryChange = vi.fn()
    renderSettings({
      onBrowseWorkDirectory: vi.fn(async () => 'D:\\Fresh Koofr Work'),
      onWorkDirectoryChange,
    })
    await user.click(screen.getByRole('tab', { name: '存储与日志' }))

    await user.click(screen.getByRole('button', { name: '选择应用数据文件夹' }))
    await user.click(screen.getByRole('checkbox', { name: /把现有数据一起移到新位置/ }))
    await user.click(screen.getByRole('button', { name: '保存数据位置' }))

    expect(onWorkDirectoryChange).toHaveBeenCalledWith('D:\\Fresh Koofr Work', false)
  })

  it('lets you change scan concurrency in storage settings', async () => {
    const user = userEvent.setup()
    const onFileScanConcurrencyChange = vi.fn()
    renderSettings({ onFileScanConcurrencyChange })
    await user.click(screen.getByRole('tab', { name: '存储与日志' }))

    const input = screen.getByRole<HTMLInputElement>('textbox', { name: /同时扫描的文件夹数/ })
    const save = screen.getByRole<HTMLButtonElement>('button', { name: '保存' })
    expect(input.value).toBe('128')
    expect(screen.getByText('请输入 1～1024 的整数')).toBeTruthy()

    for (const invalid of ['0', '1025', '1.5', '1e2', 'abc']) {
      await user.clear(input)
      await user.type(input, invalid)
      expect(save.disabled).toBe(true)
    }

    await user.clear(input)
    await user.type(input, '1024')
    expect(onFileScanConcurrencyChange).not.toHaveBeenCalled()
    await user.click(save)
    expect(onFileScanConcurrencyChange).toHaveBeenCalledExactlyOnceWith(1024)
  })

  it('saves logging location, level, retention and rotation together', async () => {
    const user = userEvent.setup()
    const onLoggingSettingsChange = vi.fn()
    renderSettings({ onLoggingSettingsChange })
    await user.click(screen.getByRole('tab', { name: '存储与日志' }))

    await user.selectOptions(screen.getByRole('combobox', { name: '记录级别' }), 'debug')
    await user.selectOptions(screen.getByRole('combobox', { name: '保留时间' }), '30')
    await user.selectOptions(screen.getByRole('combobox', { name: '单文件上限' }), '25')
    await user.click(screen.getByRole('button', { name: '保存日志设置' }))

    expect(onLoggingSettingsChange).toHaveBeenCalledWith({
      logLevel: 'debug',
      logRetentionDays: 30,
      logMaxFileSizeMb: 25,
    })
  })
})

describe('SettingsPanel transfer recovery', () => {
  it('enables automatic continuation for network errors', async () => {
    const user = userEvent.setup()
    const onTransferSettingsChange = vi.fn()
    renderSettings({ onTransferSettingsChange })
    await user.click(screen.getByRole('tab', { name: '传输' }))

    await user.click(screen.getByRole('switch', { name: '遇到网络错误时自动继续' }))

    expect(onTransferSettingsChange).toHaveBeenCalledWith({
      autoRetryNetworkErrors: true,
      networkRetryLimit: 8,
      networkRetryIntervalSeconds: 5,
    })
  })
})

describe('SettingsPanel new sections', () => {
  it('changes appearance density', async () => {
    const user = userEvent.setup()
    const onAppearanceChange = vi.fn()
    renderSettings({ onAppearanceChange })
    await user.click(screen.getByRole('tab', { name: '外观' }))

    await user.selectOptions(screen.getByRole('combobox', { name: /界面密度/ }), 'compact')

    expect(onAppearanceChange).toHaveBeenCalledWith({
      language: 'system',
      reduceMotion: false,
      density: 'compact',
    })
  })

  it('toggles launch at login under general', async () => {
    const user = userEvent.setup()
    const onGeneralChange = vi.fn()
    renderSettings({ onGeneralChange })
    await user.click(screen.getByRole('tab', { name: '通用' }))

    await user.click(screen.getByRole('switch', { name: '开机启动 Suitcase' }))

    expect(onGeneralChange).toHaveBeenCalledWith({
      launchAtLogin: true,
      closeToTray: true,
      minimizeToTray: false,
      confirmQuitWithTransfers: true,
    })
  })

  it('updates transfer advanced concurrency', async () => {
    const user = userEvent.setup()
    const onTransferAdvancedChange = vi.fn()
    renderSettings({ onTransferAdvancedChange })
    await user.click(screen.getByRole('tab', { name: '传输' }))

    await user.selectOptions(
      screen.getByRole('combobox', { name: /同时下载的文件数/ }),
      '8',
    )

    expect(onTransferAdvancedChange).toHaveBeenCalledWith({
      uploadConcurrency: 2,
      downloadConcurrency: 8,
      defaultSplitPartMib: 64,
      autoSplitThresholdMib: 512,
    })
  })

  it('enables the floating transfer window under notifications and marks the prompt handled', async () => {
    const user = userEvent.setup()
    const onNotificationChange = vi.fn()
    renderSettings({ onNotificationChange })
    await user.click(screen.getByRole('tab', { name: '通知与悬浮窗' }))

    await user.click(screen.getByRole('switch', { name: '显示传输悬浮窗' }))

    expect(onNotificationChange).toHaveBeenCalledWith({
      notifyOnComplete: true,
      notifySound: false,
      trayBadge: true,
      floatingWindowEnabled: true,
      floatingWindowPrompted: true,
      floatingWindowCompactEnabled: true,
      floatingWindowClickToggleEnabled: true,
      floatingWindowDoubleClickOpenEnabled: true,
    })
  })

  it('keeps saved login management under Account & security instead of logs', async () => {
    const user = userEvent.setup()
    const onForgetLogin = vi.fn()
    renderSettings({
      settings: { ...SETTINGS, savedEmail: 'user@example.com' },
      onForgetLogin,
    })
    await user.click(screen.getByRole('tab', { name: '账户与安全' }))
    expect(screen.getByText('user@example.com')).not.toBeNull()
    await user.click(screen.getByRole('button', { name: '删除' }))
    expect(onForgetLogin).toHaveBeenCalledTimes(1)
  })

  it('shows version info in the about section', async () => {
    const user = userEvent.setup()
    renderSettings({
      versionInfo: {
        version: '2.1.0',
        homepageUrl: 'https://example.test/home',
        releasesUrl: 'https://example.test/releases',
        issuesUrl: 'https://example.test/issues',
        license: 'MIT',
      },
    })
    await user.click(screen.getByRole('tab', { name: '关于' }))
    expect(screen.getByText('2.1.0')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'https://example.test/home' })).toBeTruthy()
  })

  it('commits bandwidth limits on blur instead of on every keystroke', async () => {
    const user = userEvent.setup()
    const onBandwidthChange = vi.fn()
    renderSettings({ onBandwidthChange })
    await user.click(screen.getByRole('tab', { name: '传输' }))

    const input = screen.getByLabelText(/全局上限/)
    await user.clear(input)
    await user.type(input, '1024')
    expect(onBandwidthChange).not.toHaveBeenCalled()

    await user.tab()
    expect(onBandwidthChange).toHaveBeenCalledWith({
      globalKbps: 1024,
      perTaskKbps: 0,
      mode: 'full',
    })
  })

  it('shows the searchable shortcuts guide under the Shortcuts tab', async () => {
    const user = userEvent.setup()
    renderSettings()
    await user.click(screen.getByRole('tab', { name: '快捷键' }))

    expect(screen.getByRole('heading', { name: '快捷键' })).not.toBeNull()
    const search = screen.getByRole('searchbox', { name: '搜索快捷键' })
    await user.type(search, 'F2')
    expect(screen.getByText('重命名所选项目')).not.toBeNull()
  })

  it('switches interface skin and displays reduced-motion note for Ceramic Float', async () => {
    const user = userEvent.setup()
    const onSkinChange = vi.fn()

    renderSettings({
      skinId: 'classic',
      onSkinChange,
    })
    await user.click(screen.getByRole('tab', { name: '外观' }))
    await user.click(screen.getByRole('radio', { name: /琉璃光影/ }))
    expect(onSkinChange).toHaveBeenCalledWith('aurora')

    renderSettings({
      settings: { ...SETTINGS, reduceMotion: true },
      skinId: 'aurora',
      onSkinChange,
    })
    const appearanceTabs = screen.getAllByRole('tab', { name: '外观' })
    await user.click(appearanceTabs[1])
    expect(screen.getByText(/琉璃光影皮肤的滑动指示与微光动效将自动保持静止/)).not.toBeNull()
  })
})
