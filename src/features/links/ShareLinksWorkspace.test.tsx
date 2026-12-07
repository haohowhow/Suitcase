import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { KoofrMount, PublicLink } from '../../types/backend'
import { publicLinks } from '../../services/publicLinks'
import { ShareLinksWorkspace } from './ShareLinksWorkspace'
import { toDateTimeLocalValue } from './linkUtils'

vi.mock('../../services/publicLinks', () => ({
  publicLinks: {
    list: vi.fn(),
    create: vi.fn(),
    remove: vi.fn(),
    updateValidity: vi.fn(),
    updatePassword: vi.fn(),
  },
}))

const MOUNTS: KoofrMount[] = [{
  id: 'mount_1',
  name: 'Koofr',
  mountType: 'koofr',
  spaceTotal: 1_000,
  spaceUsed: 100,
  online: true,
  isPrimary: true,
  isShared: false,
}]

const FUTURE_MS = Date.now() + 5 * 86_400_000
const PAST_MS = Date.now() - 86_400_000

const DOWNLOAD_LINK: PublicLink = {
  id: 'download_1',
  name: 'report.pdf',
  path: '/Docs/report.pdf',
  counter: 3,
  url: 'https://app.koofr.net/links/download_1',
  shortUrl: 'https://k00.fr/report',
  hasPassword: false,
  kind: 'download',
  validTo: FUTURE_MS,
}

const UPLOAD_LINK: PublicLink = {
  id: 'upload_1',
  name: 'incoming',
  path: '/incoming/',
  counter: 1,
  url: 'https://app.koofr.net/receive/upload_1',
  shortUrl: 'https://k00.fr/incoming',
  hasPassword: true,
  kind: 'upload',
  validTo: PAST_MS,
}

describe('ShareLinksWorkspace', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(publicLinks.list).mockResolvedValue([DOWNLOAD_LINK])
    vi.mocked(publicLinks.remove).mockResolvedValue()
  })

  it('loads links for the selected storage and supports filtering', async () => {
    const user = userEvent.setup()
    render(<ShareLinksWorkspace mounts={MOUNTS} />)

    expect((await screen.findByRole('textbox', { name: 'report.pdf 的链接地址' })).getAttribute('value'))
      .toBe(DOWNLOAD_LINK.shortUrl)
    expect(publicLinks.list).toHaveBeenCalledWith('mount_1')

    await user.type(screen.getByRole('searchbox', { name: '筛选分享链接' }), 'missing')
    expect(screen.getByText('没有匹配的下载链接')).not.toBeNull()
  })

  it('displays expiration status for active, expired, and never-expiring links', async () => {
    vi.mocked(publicLinks.list).mockResolvedValue([
      DOWNLOAD_LINK,
      UPLOAD_LINK,
      { ...DOWNLOAD_LINK, id: 'download_2', name: 'forever.txt', path: '/forever.txt', validTo: undefined },
    ])
    render(<ShareLinksWorkspace mounts={MOUNTS} />)

    await screen.findByText('report.pdf')
    expect(screen.getByText(/^到期于 /)).not.toBeNull()
    expect(screen.getByText(/^已过期 · /)).not.toBeNull()
    expect(screen.getByText('永不过期')).not.toBeNull()
  })

  it('requires a second click before revoking a link', async () => {
    const user = userEvent.setup()
    render(<ShareLinksWorkspace mounts={MOUNTS} />)

    await screen.findByText('report.pdf')
    await user.click(screen.getByRole('button', { name: '撤销 report.pdf' }))
    expect(publicLinks.remove).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: '确认撤销 report.pdf' }))

    await waitFor(() => expect(publicLinks.remove).toHaveBeenCalledWith('mount_1', 'download_1', 'download'))
    expect(screen.queryByText('report.pdf')).toBeNull()
  })

  it('opens the QR code modal for download and expired password-protected upload links', async () => {
    const user = userEvent.setup()
    vi.mocked(publicLinks.list).mockResolvedValue([DOWNLOAD_LINK, UPLOAD_LINK])
    render(<ShareLinksWorkspace mounts={MOUNTS} />)

    await screen.findByText('report.pdf')
    await user.click(screen.getByRole('button', { name: '查看 report.pdf 的二维码' }))

    const downloadDialog = screen.getByRole('dialog')
    expect(within(downloadDialog).getByRole('img', { name: 'report.pdf 的分享二维码' })).not.toBeNull()
    expect(within(downloadDialog).getByText('用手机扫码即可直接打开并下载。')).not.toBeNull()
    await user.click(within(downloadDialog).getByRole('button', { name: '复制链接' }))
    expect(within(downloadDialog).getByRole('button', { name: '已复制' })).not.toBeNull()
    await user.click(within(downloadDialog).getAllByRole('button', { name: '关闭' })[0])

    await user.click(screen.getByRole('button', { name: '查看 incoming 的二维码' }))
    const uploadDialog = screen.getByRole('dialog')
    expect(within(uploadDialog).getByRole('img', { name: 'incoming 的分享二维码' })).not.toBeNull()
    expect(within(uploadDialog).getByText('用手机扫码即可直接向此文件夹上传文件。')).not.toBeNull()
    expect(within(uploadDialog).getByText('此链接已过期，扫码前请先延长有效期。')).not.toBeNull()
    expect(within(uploadDialog).getByText('此链接受密码保护，扫码打开后需输入分享密码。')).not.toBeNull()
  })

  it('updates expiration to never or custom datetime', async () => {
    const user = userEvent.setup()
    const onNotice = vi.fn()
    vi.mocked(publicLinks.updateValidity).mockResolvedValue({ ...DOWNLOAD_LINK, validTo: undefined })
    render(<ShareLinksWorkspace mounts={MOUNTS} onNotice={onNotice} />)

    await screen.findByText('report.pdf')
    await user.click(screen.getByRole('button', { name: '编辑 report.pdf' }))

    const dialog = screen.getByRole('dialog')
    await user.selectOptions(within(dialog).getByRole('combobox', { name: '修改有效期' }), 'never')
    await user.click(within(dialog).getByRole('button', { name: '保存更改' }))

    await waitFor(() => expect(publicLinks.updateValidity).toHaveBeenCalledWith(
      'mount_1',
      'download_1',
      'download',
      { mode: 'never' },
    ))
    expect(onNotice).toHaveBeenCalledWith('已更新分享链接设置')
    expect(screen.queryByRole('dialog')).toBeNull()

    const customMs = new Date(Date.now() + 10 * 86_400_000)
    customMs.setSeconds(0, 0)
    const customInputValue = toDateTimeLocalValue(customMs.getTime())
    vi.mocked(publicLinks.updateValidity).mockResolvedValue({
      ...DOWNLOAD_LINK,
      validTo: customMs.getTime(),
    })

    await user.click(screen.getByRole('button', { name: '编辑 report.pdf' }))
    const dialog2 = screen.getByRole('dialog')
    await user.selectOptions(within(dialog2).getByRole('combobox', { name: '修改有效期' }), 'custom')
    fireEvent.change(within(dialog2).getByLabelText('自定义到期时间'), { target: { value: customInputValue } })
    await user.click(within(dialog2).getByRole('button', { name: '保存更改' }))

    await waitFor(() => expect(publicLinks.updateValidity).toHaveBeenLastCalledWith(
      'mount_1',
      'download_1',
      'download',
      { mode: 'expireAt', validTo: customMs.getTime() },
    ))
  })

  it('resets random password and stays open showing the generated password', async () => {
    const user = userEvent.setup()
    vi.mocked(publicLinks.updatePassword).mockResolvedValue({
      ...DOWNLOAD_LINK,
      hasPassword: true,
      generatedPassword: 'xyz789',
    })
    render(<ShareLinksWorkspace mounts={MOUNTS} />)

    await screen.findByText('report.pdf')
    await user.click(screen.getByRole('button', { name: '编辑 report.pdf' }))

    const dialog = screen.getByRole('dialog')
    await user.selectOptions(within(dialog).getByRole('combobox', { name: '修改密码设置' }), 'reset')
    await user.click(within(dialog).getByRole('button', { name: '保存更改' }))

    await waitFor(() => expect(publicLinks.updatePassword).toHaveBeenCalledWith(
      'mount_1',
      'download_1',
      'download',
      { mode: 'reset' },
    ))
    expect(within(dialog).getByText('分享密码已更新')).not.toBeNull()
    expect(within(dialog).getByRole('textbox', { name: '更新后的分享密码' }).getAttribute('value')).toBe('xyz789')
    await user.click(within(dialog).getByRole('button', { name: '完成' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('validates and sets a custom password, and hides remove when passwordRequired is true', async () => {
    const user = userEvent.setup()
    vi.mocked(publicLinks.list).mockResolvedValue([{
      ...DOWNLOAD_LINK,
      hasPassword: true,
      passwordRequired: true,
    }])
    vi.mocked(publicLinks.updatePassword).mockResolvedValue({
      ...DOWNLOAD_LINK,
      hasPassword: true,
      passwordRequired: true,
    })
    render(<ShareLinksWorkspace mounts={MOUNTS} />)

    await screen.findByText('report.pdf')
    await user.click(screen.getByRole('button', { name: '编辑 report.pdf' }))

    const dialog = screen.getByRole('dialog')
    expect(within(dialog).queryByRole('option', { name: '移除密码保护' })).toBeNull()
    expect(within(dialog).getByText('Koofr 要求此文件必须启用密码保护，无法移除密码。')).not.toBeNull()

    await user.selectOptions(within(dialog).getByRole('combobox', { name: '修改密码设置' }), 'set')
    await user.type(within(dialog).getByLabelText('自定义分享密码'), 'bad!')
    await user.click(within(dialog).getByRole('button', { name: '保存更改' }))
    expect(within(dialog).getByRole('alert').textContent).toBe('分享密码需为 6 至 16 位英文字母或数字。')
    expect(publicLinks.updatePassword).not.toHaveBeenCalled()

    await user.clear(within(dialog).getByLabelText('自定义分享密码'))
    await user.type(within(dialog).getByLabelText('自定义分享密码'), 'Secret99')
    await user.click(within(dialog).getByRole('button', { name: '保存更改' }))

    await waitFor(() => expect(publicLinks.updatePassword).toHaveBeenCalledWith(
      'mount_1',
      'download_1',
      'download',
      { mode: 'set', password: 'Secret99' },
    ))
    expect(within(dialog).getByRole('textbox', { name: '更新后的分享密码' }).getAttribute('value')).toBe('Secret99')
  })

  it('removes password and preserves saved validity when a subsequent password update fails', async () => {
    const user = userEvent.setup()
    vi.mocked(publicLinks.list).mockResolvedValue([UPLOAD_LINK])
    vi.mocked(publicLinks.updateValidity).mockResolvedValue({
      ...UPLOAD_LINK,
      validTo: undefined,
    })
    vi.mocked(publicLinks.updatePassword)
      .mockRejectedValueOnce({ code: 'remote_error', message: 'Koofr 暂时无法完成此操作。' })
      .mockResolvedValueOnce({
        ...UPLOAD_LINK,
        validTo: undefined,
        hasPassword: false,
      })
    render(<ShareLinksWorkspace mounts={MOUNTS} />)

    await screen.findByText('incoming')
    await user.click(screen.getByRole('button', { name: '编辑 incoming' }))

    const dialog = screen.getByRole('dialog')
    await user.selectOptions(within(dialog).getByRole('combobox', { name: '修改有效期' }), 'never')
    await user.selectOptions(within(dialog).getByRole('combobox', { name: '修改密码设置' }), 'remove')
    await user.click(within(dialog).getByRole('button', { name: '保存更改' }))

    await waitFor(() => expect(publicLinks.updatePassword).toHaveBeenCalledTimes(1))
    expect(within(dialog).getByRole('alert').textContent).toBe('Koofr 暂时无法完成此操作。')
    expect(within(dialog).getByText('永不过期', { selector: 'span' })).not.toBeNull()
    expect((within(dialog).getByRole('combobox', { name: '修改有效期' }) as HTMLSelectElement).value).toBe('keep')

    await user.click(within(dialog).getByRole('button', { name: '保存更改' }))
    await waitFor(() => expect(publicLinks.updateValidity).toHaveBeenCalledTimes(1))
    expect(publicLinks.updatePassword).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('jumps back to the containing folder or receive folder in My files', async () => {
    const user = userEvent.setup()
    const onOpenLocation = vi.fn()
    vi.mocked(publicLinks.list).mockResolvedValue([DOWNLOAD_LINK, UPLOAD_LINK])
    render(<ShareLinksWorkspace mounts={MOUNTS} onOpenLocation={onOpenLocation} />)

    await screen.findByText('report.pdf')
    await user.click(screen.getByRole('button', { name: '打开 report.pdf 所在目录' }))
    expect(onOpenLocation).toHaveBeenCalledWith('mount_1', '/Docs')

    await user.click(screen.getByRole('button', { name: '打开 incoming 所在目录' }))
    expect(onOpenLocation).toHaveBeenCalledWith('mount_1', '/incoming')
  })
})
