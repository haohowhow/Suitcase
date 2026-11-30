import { Compass, Eye, FileSliders, FolderSearch, Search } from 'lucide-react'
import { Fragment, useMemo, useState } from 'react'
import { translateUiText } from '../i18n'
import {
  SHORTCUT_GROUPS,
  type ShortcutCategoryId,
  type ShortcutItem,
} from '../shortcuts'
import { Modal } from './Modal'

const GROUP_ICONS = {
  global: Compass,
  navigation: FolderSearch,
  files: FileSliders,
  preview: Eye,
} satisfies Record<ShortcutCategoryId, typeof Compass>

function searchText(item: ShortcutItem, groupTitle: string) {
  const parts = [item.action, item.description, item.scope ?? '', groupTitle]
  const translated = parts.map((part) => translateUiText(part, 'en-US'))
  const keys = item.chords.map((chord) => chord.map((token) => token.label).join('+'))
  const englishKeys = item.chords.map((chord) => chord
    .map((token) => (token.translatable ? translateUiText(token.label, 'en-US') : token.label)).join('+'))
  return [...parts, ...translated, ...keys, ...englishKeys].join('\n').toLocaleLowerCase()
}

export function KeyboardShortcutsContent({ autoFocusSearch = false }: { readonly autoFocusSearch?: boolean }) {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<ShortcutCategoryId | 'all'>('all')

  const groups = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase().replace(/\s+/g, '')
    return SHORTCUT_GROUPS
      .filter((group) => category === 'all' || group.id === category)
      .map((group) => ({
        ...group,
        items: group.items.filter((item) => !needle
          || searchText(item, group.title).replace(/\s+/g, '').includes(needle)),
      }))
      .filter((group) => group.items.length > 0)
  }, [category, query])

  return (
    <div className="shortcuts-guide">
      <div className="shortcuts-toolbar">
        <label className="search-box shortcuts-search">
          <Search size={15} strokeWidth={1.8} aria-hidden="true" />
          <input
            type="search"
            value={query}
            autoFocus={autoFocusSearch}
            placeholder="搜索快捷键或操作"
            aria-label="搜索快捷键"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query) {
                event.preventDefault()
                event.stopPropagation()
                setQuery('')
              }
            }}
          />
        </label>
        <div className="shortcuts-filters" role="group" aria-label="快捷键分类">
          <button
            type="button"
            className={`shortcuts-filter-pill${category === 'all' ? ' shortcuts-filter-pill--active' : ''}`}
            aria-pressed={category === 'all'}
            onClick={() => setCategory('all')}
          >
            全部
          </button>
          {SHORTCUT_GROUPS.map((group) => (
            <button
              type="button"
              key={group.id}
              className={`shortcuts-filter-pill${category === group.id ? ' shortcuts-filter-pill--active' : ''}`}
              aria-pressed={category === group.id}
              onClick={() => setCategory(group.id)}
            >
              {group.title}
            </button>
          ))}
        </div>
      </div>

      {groups.map((group) => {
        const Icon = GROUP_ICONS[group.id]
        return (
          <section className="shortcuts-group" key={group.id} aria-label={group.title}>
            <header className="shortcuts-group__header">
              <Icon size={15} strokeWidth={1.8} aria-hidden="true" />
              <h4>{group.title}</h4>
              <span>{group.description}</span>
            </header>
            <ul className="shortcuts-list">
              {group.items.map((item) => (
                <li className="shortcuts-row" key={item.id}>
                  <div className="shortcuts-row__info">
                    <strong>
                      {item.action}
                      {item.scope ? <em className="shortcuts-scope">{item.scope}</em> : null}
                    </strong>
                    <span>{item.description}</span>
                  </div>
                  <div className="shortcuts-row__keys">
                    {item.chords.map((chord, chordIndex) => (
                      <Fragment key={chordIndex}>
                        {chordIndex > 0 ? <span className="shortcuts-or">或</span> : null}
                        <span className="shortcut-chord">
                          {chord.map((token, tokenIndex) => (
                            <Fragment key={tokenIndex}>
                              {tokenIndex > 0 ? <span className="shortcuts-plus" aria-hidden="true">+</span> : null}
                              <kbd className="shortcut-key" translate={token.translatable ? undefined : 'no'}>
                                {token.label}
                              </kbd>
                            </Fragment>
                          ))}
                        </span>
                      </Fragment>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )
      })}

      {groups.length === 0 ? (
        <div className="empty-state">
          <Search size={20} strokeWidth={1.7} />
          <strong>没有匹配的快捷键</strong>
          <span>试试其他关键词或按键名称</span>
        </div>
      ) : null}

      <p className="shortcuts-tip">在输入框中输入文字时，单键快捷键会自动暂停。</p>
    </div>
  )
}

export function KeyboardShortcutsModal({ onClose }: { readonly onClose: () => void }) {
  return (
    <Modal title="快捷键" actionLabel="关闭" className="modal--shortcuts" onClose={onClose}>
      <KeyboardShortcutsContent autoFocusSearch />
    </Modal>
  )
}
