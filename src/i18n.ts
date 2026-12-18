import type { InterfaceLanguage } from './types/backend'
import { catalog, patterns } from './i18nCatalog'

const enUs: Record<string, string> = {
  '搜索云端文件 (Ctrl+K)': 'Search cloud files (Ctrl+K)',
  '总量未知': 'Total unknown',
  '已传输': 'Transferred',
  '收起侧边栏': 'Collapse sidebar',
  '展开侧边栏': 'Expand sidebar',
  '我的文件': 'My files',
  '最近': 'Recent',
  '与我共享': 'Shared with me',
  '分享链接': 'Shared links',
  '回收站': 'Trash',
  '设置': 'Settings',
  '退出登录': 'Sign out',
  '上传': 'Upload',
  '下载': 'Download',
  '新建文件夹': 'New folder',
  '刷新': 'Refresh',
  '搜索': 'Search',
  '名称': 'Name',
  '大小': 'Size',
  '修改时间': 'Modified',
  '外观': 'Appearance',
  '常规': 'General',
  '传输': 'Transfers',
  '带宽': 'Bandwidth',
  '通知': 'Notifications',
  '安全': 'Security',
  '历史': 'History',
  '存储与缓存': 'Storage and cache',
  '日志': 'Logs',
  '关于': 'About',
  '界面语言': 'Interface language',
  '切换后立即刷新应用界面': 'The app interface refreshes immediately',
  '跟随系统': 'Use system language',
  '简体中文': 'Simplified Chinese',
  '英文': 'English',
  '减少动态效果': 'Reduce motion',
  '界面密度': 'Interface density',
  '标准': 'Standard',
  '紧凑': 'Compact',
  '开机时启动': 'Launch at login',
  '关闭窗口时最小化到托盘': 'Close window to tray',
  '最小化时隐藏到托盘': 'Hide in tray when minimized',
  '有传输任务时退出前确认': 'Confirm before quitting with active transfers',
  '上传并发数': 'Concurrent uploads',
  '下载并发数': 'Concurrent downloads',
  '默认分卷大小': 'Default part size',
  '自动分卷提示阈值': 'Split-upload prompt threshold',
  '提示改用分卷的阈值': 'Prompt to use split upload above',
  '冲突处理': 'Conflict handling',
  '每次询问': 'Ask every time',
  '跳过': 'Skip',
  '自动加序号': 'Add a number automatically',
  '下载完成后打开文件夹': 'Open folder after download',
  '适用于文件、文件夹、保险箱和继续的下载': 'Applies to files, folders, vaults, and resumed downloads',
  '下载后校验文件完整性': 'Verify file integrity after download',
  '失败分片保留天数': 'Days to keep failed partial files',
  '不限速': 'Unlimited',
  '限速': 'Limited',
  '电脑空闲时全速': 'Full speed while the PC is idle',
  '全局速度上限': 'Global speed limit',
  '单任务速度上限': 'Per-task speed limit',
  '传输完成时通知': 'Notify when transfers finish',
  '设置传输完成提醒与任务栏角标。': 'Configure completion alerts and taskbar badges.',
  '播放通知声音': 'Play notification sound',
  '显示任务栏角标': 'Show taskbar badge',
  '显示传输悬浮窗': 'Show transfer floating window',
  '置顶显示上传、下载或暂停状态；支持单击暂停或继续、双击打开主窗口': 'Keep upload, download, or paused status on top; click to pause/resume, double-click to open the main window',
  '显示传输悬浮窗？': 'Show the transfer floating window?',
  '开启悬浮窗': 'Enable floating window',
  '正在开启…': 'Enabling…',
  '暂不开启': 'Not now',
  '开启后会在桌面置顶显示当前传输进度与状态，方便在后台传输时随时查看。': 'Keeps transfer progress and status pinned on your desktop so you can check background transfers at a glance.',
  '悬浮窗可自由拖动位置，单击暂停或继续任务，双击返回主窗口。': 'Drag it anywhere on screen, click to pause or resume tasks, or double-click to return to the main window.',
  '链接默认类型': 'Default link type',
  '下载链接': 'Download link',
  '接收文件链接': 'File request link',
  '默认有效期': 'Default expiration',
  '要求密码': 'Require password',
  '空闲自动退出登录': 'Sign out after inactivity',
  '保留天数': 'Retention days',
  '保留条数': 'Maximum entries',
  '清理已完成记录': 'Clear finished entries',
  '缓存模式': 'Cache mode',
  '关闭缓存': 'Cache off',
  '仅内存': 'Memory only',
  '磁盘缓存': 'Disk cache',
  '清空缓存': 'Clear cache',
  '清空日志': 'Clear logs',
  '项目主页': 'Project homepage',
  '发布页': 'Releases',
  '反馈问题': 'Report an issue',
  '保存': 'Save',
  '取消': 'Cancel',
  '完成': 'Done',
  '排队中': 'Queued',
  '正在传输': 'Transferring',
  '等待网络重试': 'Waiting to retry',
  '分卷进度': 'Part progress',
  '已暂停': 'Paused',
  '已完成': 'Completed',
  '已取消': 'Cancelled',
  '失败': 'Failed',
  '暂停': 'Pause',
  '继续': 'Resume',
  '打开文件夹': 'Open folder',
  '打开文件': 'Open file',
  '登录': 'Sign in',
  '邮箱': 'Email',
  '应用专用密码': 'App password',
  '记住我': 'Remember me',
  '连接 Koofr': 'Connect to Koofr',
  '创建链接': 'Create link',
  '复制链接': 'Copy link',
  '链接已创建': 'Link created',
  '一次性生成的分享密码': 'One-time generated share password',
  '播放': 'Play',
  '预览': 'Preview',
  '关闭': 'Close',
  '下载后打开': 'Download and open',
  '上一页': 'Previous page',
  '下一页': 'Next page',
  '页码': 'Page number',
  '适应宽度': 'Fit width',
  '编码': 'Encoding',
  '文本编码': 'Text encoding',
  '自动检测': 'Auto detect',
  '自动换行': 'Wrap lines',
  '缩小': 'Zoom out',
  '放大': 'Zoom in',
  '适应窗口': 'Fit window',
  '实际大小': 'Actual size',
  '旋转': 'Rotate',
  '正在加载预览…': 'Loading preview…',
  '文件较大，仅显示前 5 MiB。': 'This file is large; only the first 5 MiB is shown.',
  '检测到无法按当前编码解码的字符。': 'Some characters could not be decoded with the selected encoding.',
  '无法解析此 PDF，请下载后打开。': 'This PDF could not be parsed. Download it to open.',
  '无法读取此文本文件，请下载后打开。': 'This text file could not be read. Download it to open.',
  '无法解析此图片，请下载后打开。': 'This image could not be decoded. Download it to open.',
  '无法播放此格式，请下载后使用系统播放器打开。': 'This media format cannot be played here. Download it to use a system player.',
  '重命名': 'Rename',
  '移动': 'Move',
  '复制': 'Copy',
  '删除': 'Delete',
  '外观主题': 'Theme',
  '帮助与反馈': 'Help and feedback',
  '上传文件': 'Upload file',
  '分卷上传大文件（可断点续传）': 'Upload large file in parts (resumable)',
  '这是一个大文件': 'This is a large file',
  '使用分卷上传': 'Use split upload',
  '直接上传': 'Upload as one file',
  '直接上传会在 Koofr 中保存为单个文件，但中断后需要从头开始。': 'Uploading as one file keeps it as a single file in Koofr, but an interruption means starting over.',
}

// The hand-written dictionary above wins over the larger catalog when both define a key.
const enResource: Record<string, string> = { ...catalog, ...enUs }

// English text can map back from several Chinese sources ("items" is both
// "项" and "个项目"); the first definition wins, and the dictionary comes first.
const zhResource: Record<string, string> = {}
for (const source of [enUs, catalog]) {
  for (const [zh, en] of Object.entries(source)) zhResource[en] ??= zh
}

const HAN = /\p{Script=Han}/u

/** Translates one UI string, keeping surrounding whitespace. Unknown text is returned unchanged. */
export function translateUiText(value: string, language: 'zh-CN' | 'en-US') {
  const resource = language === 'en-US' ? enResource : zhResource
  const leading = value.match(/^\s*/)?.[0] ?? ''
  const trailing = value.match(/\s*$/)?.[0] ?? ''
  const content = value.trim()
  if (!content) return value
  const exact = resource[content]
  if (exact) return `${leading}${exact}${trailing}`
  // Patterns only describe Chinese templates that embed names or numbers.
  if (language !== 'en-US' || !HAN.test(content)) return value
  const translate = (text: string) => translateUiText(text, language)
  for (const [pattern, build] of patterns) {
    const match = content.match(pattern)
    if (match) return `${leading}${build(match, translate)}${trailing}`
  }
  return value
}

const translatedAttributes = ['aria-label', 'placeholder', 'title'] as const

// File names, paths and other account data are marked with the standard
// `translate="no"` attribute. Translation works on whole-string matches, so
// without this a folder called "Download" or "设置" would be shown under its
// dictionary translation instead of its real name.
const USER_CONTENT_SELECTOR = '[translate="no"]'

function isUserContent(node: Node) {
  const element = node instanceof Element ? node : node.parentElement
  return Boolean(element?.closest(USER_CONTENT_SELECTOR))
}

export function resolvedLanguage(language: InterfaceLanguage): 'zh-CN' | 'en-US' {
  if (language === 'zhCn') return 'zh-CN'
  if (language === 'enUs') return 'en-US'
  return navigator.language.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US'
}

const originalTextSource = new WeakMap<Text, string>()
const lastWrittenText = new WeakMap<Text, string>()
const originalAttributeSource = new WeakMap<Element, Map<string, string>>()
const lastWrittenAttribute = new WeakMap<Element, Map<string, string>>()

export function installRuntimeTranslations(
  root: HTMLElement,
  language: InterfaceLanguage,
) {
  const resolved = resolvedLanguage(language)
  document.documentElement.lang = resolved
  const translateText = (value: string) => translateUiText(value, resolved)

  const syncTextNode = (node: Text) => {
    const current = node.textContent
    if (!current) return
    const previousWritten = lastWrittenText.get(node)
    let source = originalTextSource.get(node)
    if (source === undefined || (previousWritten !== undefined && current !== previousWritten)) {
      source = current
      originalTextSource.set(node, source)
    }
    const target = resolved === 'zh-CN'
      ? (HAN.test(source) ? source : translateText(source))
      : translateText(source)
    if (target !== current) {
      lastWrittenText.set(node, target)
      node.textContent = target
    } else {
      lastWrittenText.set(node, current)
    }
  }

  const syncAttribute = (element: HTMLElement, attribute: string) => {
    const current = element.getAttribute(attribute)
    if (!current) return
    let sourceMap = originalAttributeSource.get(element)
    if (!sourceMap) {
      sourceMap = new Map()
      originalAttributeSource.set(element, sourceMap)
    }
    let writtenMap = lastWrittenAttribute.get(element)
    if (!writtenMap) {
      writtenMap = new Map()
      lastWrittenAttribute.set(element, writtenMap)
    }
    const previousWritten = writtenMap.get(attribute)
    let source = sourceMap.get(attribute)
    if (source === undefined || (previousWritten !== undefined && current !== previousWritten)) {
      source = current
      sourceMap.set(attribute, source)
    }
    const target = resolved === 'zh-CN'
      ? (HAN.test(source) ? source : translateText(source))
      : translateText(source)
    if (target !== current) {
      writtenMap.set(attribute, target)
      element.setAttribute(attribute, target)
    } else {
      writtenMap.set(attribute, current)
    }
  }

  const translateSubtree = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      syncTextNode(node as Text)
      return
    }
    if (!(node instanceof HTMLElement)) return
    if (node.matches(USER_CONTENT_SELECTOR)) return
    for (const attribute of translatedAttributes) {
      syncAttribute(node, attribute)
    }
    for (const child of node.childNodes) translateSubtree(child)
  }
  // Mutations can land anywhere, so the entry point checks the ancestors once;
  // the walk below then only has to look at each element itself.
  const translateNode = (node: Node) => {
    if (!isUserContent(node)) translateSubtree(node)
  }
  translateNode(root)
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === 'childList') {
        for (const node of mutation.addedNodes) translateNode(node)
      } else if (mutation.type === 'characterData') {
        if (!isUserContent(mutation.target) && mutation.target.nodeType === Node.TEXT_NODE) {
          syncTextNode(mutation.target as Text)
        }
      } else if (
        mutation.type === 'attributes'
        && mutation.attributeName
        && mutation.target instanceof HTMLElement
        && !isUserContent(mutation.target)
      ) {
        syncAttribute(mutation.target, mutation.attributeName)
      }
    }
  })
  observer.observe(root, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: [...translatedAttributes],
  })
  return () => observer.disconnect()
}
