import { afterEach, describe, expect, it } from 'vitest'
import { installRuntimeTranslations, translateUiText } from './i18n'

function mount(html: string) {
  const root = document.createElement('div')
  root.innerHTML = html
  document.body.append(root)
  return root
}

// MutationObserver callbacks are delivered asynchronously.
function nextMutationBatch() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

describe('installRuntimeTranslations', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('translates interface text but leaves marked user content alone in English', () => {
    const root = mount(
      '<button title="设置">设置</button><strong translate="no" title="设置">设置</strong>',
    )

    const stop = installRuntimeTranslations(root, 'enUs')

    expect(root.querySelector('button')?.textContent).toBe('Settings')
    expect(root.querySelector('button')?.getAttribute('title')).toBe('Settings')
    expect(root.querySelector('strong')?.textContent).toBe('设置')
    expect(root.querySelector('strong')?.getAttribute('title')).toBe('设置')
    stop()
  })

  it('does not rename an English-named folder while the interface is Chinese', () => {
    const root = mount(
      '<span>Download</span><div translate="no"><strong>Download</strong></div>',
    )

    const stop = installRuntimeTranslations(root, 'zhCn')

    expect(root.querySelector('span')?.textContent).toBe('下载')
    expect(root.querySelector('strong')?.textContent).toBe('Download')
    stop()
  })

  it('keeps skipping user content that is added or edited later', async () => {
    const root = mount('<ul></ul>')
    const stop = installRuntimeTranslations(root, 'zhCn')

    const item = document.createElement('li')
    item.innerHTML = '<strong translate="no">Logs</strong><span>Logs</span>'
    root.querySelector('ul')?.append(item)
    await nextMutationBatch()

    expect(item.querySelector('strong')?.textContent).toBe('Logs')
    expect(item.querySelector('span')?.textContent).toBe('日志')

    const name = item.querySelector('strong')?.firstChild
    if (name) name.textContent = 'History'
    await nextMutationBatch()

    expect(item.querySelector('strong')?.textContent).toBe('History')
    stop()
  })

  it('restores dynamic pattern-translated text when switching from English back to Chinese', () => {
    const root = mount('<div aria-label="打开传输面板，2 项正在下载">已删除 3 个项目</div>')

    const stopEn = installRuntimeTranslations(root, 'enUs')
    expect(root.querySelector('div')?.textContent).toBe('Deleted 3 items')
    expect(root.querySelector('div')?.getAttribute('aria-label')).toBe('Open Transfers, 2 downloading')
    stopEn()

    const stopZh = installRuntimeTranslations(root, 'zhCn')
    expect(root.querySelector('div')?.textContent).toBe('已删除 3 个项目')
    expect(root.querySelector('div')?.getAttribute('aria-label')).toBe('打开传输面板，2 项正在下载')
    stopZh()
  })

  it('translates dynamically updated attributes on mounted elements', async () => {
    const root = mount('<input placeholder="筛选最近的文件" />')
    const stop = installRuntimeTranslations(root, 'enUs')
    const input = root.querySelector('input')!
    expect(input.getAttribute('placeholder')).toBe('Filter recent files')

    input.setAttribute('placeholder', '筛选回收站')
    await nextMutationBatch()
    expect(input.getAttribute('placeholder')).toBe('Filter trash')
    stop()
  })
})

describe('translateUiText', () => {
  it('translates catalog entries and keeps surrounding whitespace', () => {
    expect(translateUiText(' 个项目 · ', 'en-US')).toBe(' items · ')
    expect(translateUiText('回收站是空的', 'en-US')).toBe('Trash is empty')
  })

  it('translates strings that embed names and numbers', () => {
    expect(translateUiText('已创建文件夹“报告”', 'en-US')).toBe('Folder “报告” created')
    expect(translateUiText('已删除 2 个项目；其余项目删除失败。', 'en-US')).toBe(
      'Deleted 2 items; The remaining items could not be deleted.',
    )
    expect(translateUiText('预览 年报.pdf', 'en-US')).toBe('Preview 年报.pdf')
    expect(translateUiText('打开 年报.pdf 所在文件夹', 'en-US')).toBe('Show the folder containing 年报.pdf')
    expect(translateUiText('取消固定 年报', 'en-US')).toBe('Unpin 年报')
    expect(translateUiText('筛选最近的文件', 'en-US')).toBe('Filter recent files')
    expect(translateUiText('1 天', 'en-US')).toBe('1 day')
    expect(translateUiText('30 天', 'en-US')).toBe('30 days')
    expect(translateUiText('已使用 12.5% 存储空间', 'en-US')).toBe('12.5% of storage used')
    expect(translateUiText('已访问 3 次', 'en-US')).toBe('Visited 3 times')
    expect(translateUiText('7 天后到期', 'en-US')).toBe('Expires in 7 days')
    expect(translateUiText('到期于 2026/12/14 19:00', 'en-US')).toBe('Expires 2026/12/14 19:00')
    expect(translateUiText('已过期 · 2026/12/01 09:00', 'en-US')).toBe('Expired · 2026/12/01 09:00')
    expect(translateUiText('查看 report.pdf 的二维码', 'en-US')).toBe('Show QR code for report.pdf')
    expect(translateUiText('编辑 report.pdf', 'en-US')).toBe('Edit report.pdf')
    expect(translateUiText('打开 report.pdf 所在目录', 'en-US')).toBe('Open containing folder for report.pdf')
    expect(translateUiText('report.pdf 的分享二维码', 'en-US')).toBe('QR code for report.pdf')
  })

  it('leaves English user text and unknown Chinese text unchanged', () => {
    expect(translateUiText('Quarterly report.pdf', 'en-US')).toBe('Quarterly report.pdf')
    expect(translateUiText('某个没有收录的句子', 'en-US')).toBe('某个没有收录的句子')
  })

  it('translates the backend error messages shown to users', () => {
    expect(translateUiText('无法连接 Koofr，请检查网络后重试。', 'en-US')).toBe(
      'Cannot reach Koofr. Check your network and try again.',
    )
  })

  it('translates parenthetical shortcut tooltips and restores them to Chinese', () => {
    const root = mount(
      '<button title="设置 (Ctrl+,)">设置</button>'
      + '<button title="预览 (空格)">预览</button>'
      + '<button title="我的文件 (Ctrl+1)">我的文件</button>',
    )

    const stopEn = installRuntimeTranslations(root, 'enUs')
    const buttons = root.querySelectorAll('button')
    expect(buttons[0].getAttribute('title')).toBe('Settings (Ctrl+,)')
    expect(buttons[1].getAttribute('title')).toBe('Preview (Space)')
    expect(buttons[2].getAttribute('title')).toBe('My files (Ctrl+1)')
    stopEn()

    const stopZh = installRuntimeTranslations(root, 'zhCn')
    expect(buttons[0].getAttribute('title')).toBe('设置 (Ctrl+,)')
    expect(buttons[1].getAttribute('title')).toBe('预览 (空格)')
    expect(buttons[2].getAttribute('title')).toBe('我的文件 (Ctrl+1)')
    stopZh()
  })
})
