/**
 * Single source of truth for keyboard shortcut metadata (shown in the
 * shortcuts guide) and for the small event guards shared by the handlers.
 */

export function isEditableTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement
    || target instanceof HTMLTextAreaElement
    || target instanceof HTMLSelectElement
    || (target instanceof HTMLElement && target.isContentEditable)
}

export function isInteractiveElement(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(
    'button, a, input, select, textarea, [role="tab"], [role="menuitem"], [role="checkbox"], [role="switch"]',
  ))
}

export function hasOpenDialog(): boolean {
  return Boolean(document.querySelector('dialog[open]'))
}

export function isPrimaryMod(event: KeyboardEvent): boolean {
  return (event.ctrlKey || event.metaKey) && !event.altKey
}

export function isRefreshShortcut(event: KeyboardEvent): boolean {
  return (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.key === 'F5')
    || (isPrimaryMod(event) && !event.shiftKey && event.key.toLowerCase() === 'r')
}

export function isShortcutsGuideToggle(event: KeyboardEvent): boolean {
  return (isPrimaryMod(event) && !event.shiftKey && (event.key === '/' || event.code === 'Slash'))
    || (!event.ctrlKey && !event.metaKey && !event.altKey && event.key === '?' && !isEditableTarget(event.target))
}

/** Next index for list navigation keys, or `null` when the key is not one. */
export function computeListStepIndex(key: string, currentIndex: number, length: number): number | null {
  if (length <= 0) return null
  switch (key) {
    case 'ArrowDown': return currentIndex < 0 ? 0 : Math.min(length - 1, currentIndex + 1)
    case 'ArrowUp': return currentIndex < 0 ? length - 1 : Math.max(0, currentIndex - 1)
    case 'Home': return 0
    case 'End': return length - 1
    default: return null
  }
}

export type ShortcutCategoryId = 'global' | 'navigation' | 'files' | 'preview'

export interface ShortcutKeyToken {
  readonly label: string
  /** Chinese keycap text that the runtime translation may rewrite. */
  readonly translatable?: boolean
}

export interface ShortcutItem {
  readonly id: string
  readonly action: string
  readonly description: string
  /** Alternative key combinations; each chord is a list of keys pressed together. */
  readonly chords: readonly (readonly ShortcutKeyToken[])[]
  readonly scope?: string
}

export interface ShortcutGroup {
  readonly id: ShortcutCategoryId
  readonly title: string
  readonly description: string
  readonly items: readonly ShortcutItem[]
}

const k = (label: string): ShortcutKeyToken => ({ label })
const kz = (label: string): ShortcutKeyToken => ({ label, translatable: true })

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    id: 'global',
    title: '全局与导航',
    description: '在任何主视图中都可使用。',
    items: [
      { id: 'cloud-search', action: '云端搜索', description: '打开云端搜索窗口', chords: [[k('Ctrl'), k('K')]] },
      { id: 'shortcuts-guide', action: '快捷键说明', description: '打开或关闭本说明（按问号键需不在输入框中）', chords: [[k('Ctrl'), k('/')], [k('?')]] },
      { id: 'settings', action: '设置', description: '打开或关闭设置', chords: [[k('Ctrl'), k(',')]] },
      { id: 'transfers', action: '传输面板', description: '显示或收起传输面板', chords: [[k('Ctrl'), k('J')]] },
      { id: 'refresh', action: '刷新', description: '刷新当前页面', chords: [[k('F5')], [k('Ctrl'), k('R')]], scope: '文件、最近、共享、回收站、同步、保险箱、存储位置' },
      { id: 'switch-view', action: '切换视图', description: '1 我的文件、2 最近的文件、3 共享、4 回收站、5 同步、6 私人保险箱、7 文件工具、8 存储位置', chords: [[k('Ctrl'), k('1 – 8')]] },
      { id: 'escape', action: '关闭 / 取消', description: '依次关闭弹窗、菜单、路径编辑、清除选择或收起传输面板', chords: [[k('Esc')]] },
    ],
  },
  {
    id: 'navigation',
    title: '文件浏览与选择',
    description: '在文件列表中浏览、选择项目。',
    items: [
      { id: 'history', action: '后退 / 前进', description: '浏览目录历史', chords: [[k('Alt'), k('←')], [k('Alt'), k('→')], [kz('鼠标侧键')]], scope: '我的文件' },
      { id: 'parent', action: '上一级目录', description: '返回上一级文件夹', chords: [[k('Alt'), k('↑')], [k('Backspace')]], scope: '我的文件、私人保险箱' },
      { id: 'path', action: '输入路径', description: '直接编辑文件夹路径', chords: [[k('Ctrl'), k('L')]], scope: '我的文件' },
      { id: 'filter', action: '筛选 / 搜索', description: '聚焦当前列表的筛选框；没有筛选框时打开云端搜索', chords: [[k('Ctrl'), k('F')]] },
      { id: 'move', action: '移动选择', description: '上下移动并选中项目', chords: [[k('↑')], [k('↓')]], scope: '文件、最近、共享、回收站、私人保险箱' },
      { id: 'extend', action: '扩展选择', description: '连续多选', chords: [[k('Shift'), k('↑')], [k('Shift'), k('↓')]] },
      { id: 'jump', action: '跳到首项 / 末项', description: '配合 Shift 可扩展选择', chords: [[k('Home')], [k('End')]] },
      { id: 'select-all', action: '全选', description: '选中当前列表的全部项目', chords: [[k('Ctrl'), k('A')]] },
      { id: 'clear', action: '清除选择', description: '清除选择或取消拖动框选', chords: [[k('Esc')]] },
      { id: 'mouse-select', action: '鼠标多选', description: '切换多选、连续范围选择，或在空白处拖动框选（拖动时按住 Ctrl 反选）', chords: [[kz('Ctrl+单击')], [kz('Shift+单击')], [kz('拖动')]] },
    ],
  },
  {
    id: 'files',
    title: '文件与文件夹操作',
    description: '对所选项目进行常见操作。',
    items: [
      { id: 'open', action: '打开', description: '打开文件夹，预览支持的文件，或下载其他文件', chords: [[k('Enter')]] },
      { id: 'quick-preview', action: '快速预览', description: '预览选中的单个支持文件', chords: [[kz('空格')]], scope: '我的文件、最近、共享、私人保险箱' },
      { id: 'new-folder', action: '新建文件夹', description: '在当前位置新建文件夹', chords: [[k('Ctrl'), k('Shift'), k('N')]], scope: '我的文件、私人保险箱' },
      { id: 'upload', action: '上传文件', description: '选择文件上传到当前位置', chords: [[k('Ctrl'), k('U')]], scope: '我的文件、私人保险箱' },
      { id: 'upload-folder', action: '上传文件夹', description: '选择文件夹上传到当前位置', chords: [[k('Ctrl'), k('Shift'), k('U')]], scope: '我的文件' },
      { id: 'download', action: '下载', description: '下载所选项目', chords: [[k('Ctrl'), k('D')]], scope: '我的文件可批量；其余视图需单选' },
      { id: 'rename', action: '重命名', description: '重命名所选项目', chords: [[k('F2')]], scope: '我的文件、私人保险箱' },
      { id: 'cut-copy', action: '剪切 / 复制', description: '剪切或复制所选项目', chords: [[k('Ctrl'), k('X')], [k('Ctrl'), k('C')]], scope: '我的文件、私人保险箱' },
      { id: 'paste', action: '粘贴', description: '粘贴到当前文件夹（保险箱中为移动 / 复制到此处）', chords: [[k('Ctrl'), k('V')]], scope: '我的文件、私人保险箱' },
      { id: 'properties', action: '属性', description: '查看所选项目属性', chords: [[k('Alt'), k('Enter')]], scope: '我的文件' },
      { id: 'delete', action: '删除', description: '删除所选项目', chords: [[k('Delete')]], scope: '我的文件、私人保险箱' },
      { id: 'context-menu', action: '右键菜单', description: '打开项目菜单', chords: [[k('Shift'), k('F10')], [k('Menu')]], scope: '我的文件' },
    ],
  },
  {
    id: 'preview',
    title: '文件预览',
    description: '在预览窗口中使用。',
    items: [
      { id: 'preview-close', action: '关闭预览', description: '关闭文件预览', chords: [[k('Esc')]] },
      { id: 'preview-space', action: '快速关闭', description: '关闭图片或 PDF 预览（音视频与文本保留原生行为）', chords: [[kz('空格')]] },
      { id: 'preview-download', action: '下载', description: '下载当前预览的文件', chords: [[k('Ctrl'), k('S')]] },
      { id: 'preview-zoom', action: '放大 / 缩小', description: '缩放图片或 PDF', chords: [[k('+')], [k('-')]], scope: '图片、PDF' },
      { id: 'preview-fit', action: '适应窗口', description: '适应窗口（图片）或适应宽度（PDF）', chords: [[k('0')]], scope: '图片、PDF' },
      { id: 'preview-actual', action: '实际大小', description: '以 100% 显示图片', chords: [[k('1')]], scope: '图片' },
      { id: 'preview-rotate', action: '旋转', description: '顺时针旋转 90°', chords: [[k('R')]], scope: '图片' },
      { id: 'preview-page', action: '上一页 / 下一页', description: '翻页', chords: [[k('←')], [k('→')], [k('PageUp')], [k('PageDown')]], scope: 'PDF' },
      { id: 'preview-wrap', action: '自动换行', description: '切换文本自动换行', chords: [[k('Alt'), k('Z')]], scope: '文本 / 代码' },
    ],
  },
]
