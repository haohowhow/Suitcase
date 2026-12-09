export const themes = [
  {
    id: 'koofr',
    label: 'Koofr 绿',
    accent: '#2fa84f',
    accentDark: '#238a3e',
    accentContrast: '#ffffff',
    accentSoft: '#eef9f1',
    accentSoftStrong: '#dcf3e2',
    auroraA: '#2fa84f',
    auroraB: '#14b8a6',
    auroraC: '#84cc16',
  },
  {
    id: 'ocean',
    label: '海湾蓝',
    accent: '#2b6ee8',
    accentDark: '#1f58c4',
    accentContrast: '#ffffff',
    accentSoft: '#eef4ff',
    accentSoftStrong: '#dde9ff',
    auroraA: '#2b6ee8',
    auroraB: '#0ea5e9',
    auroraC: '#6366f1',
  },
  {
    id: 'iris',
    label: '鸢尾紫',
    accent: '#694ed6',
    accentDark: '#553ab8',
    accentContrast: '#ffffff',
    accentSoft: '#f3f0ff',
    accentSoftStrong: '#e6e0ff',
    auroraA: '#694ed6',
    auroraB: '#a855f7',
    auroraC: '#38bdf8',
  },
  {
    id: 'coral',
    label: '珊瑚红',
    accent: '#e04f4a',
    accentDark: '#c43c37',
    accentContrast: '#ffffff',
    accentSoft: '#fef1f0',
    accentSoftStrong: '#fde2e0',
    auroraA: '#e04f4a',
    auroraB: '#f59e0b',
    auroraC: '#ec4899',
  },
  {
    id: 'berry',
    label: '莓果粉',
    accent: '#bc4372',
    accentDark: '#9e325c',
    accentContrast: '#ffffff',
    accentSoft: '#fef0f6',
    accentSoftStrong: '#f8deea',
    auroraA: '#bc4372',
    auroraB: '#8b5cf6',
    auroraC: '#f472b6',
  },
] as const

export type ThemeId = (typeof themes)[number]['id']

export const skins = [
  {
    id: 'classic',
    label: '素雅经典',
    badge: '通栏极简',
    description: '通栏无缝分栏与温润纸墨色调，克制利落、零视觉干扰，专注高效文件管理。',
    tags: ['无缝分栏', '克制护眼', '零干扰'],
  },
  {
    id: 'aurora',
    label: '琉璃光影',
    badge: '双悬浮磨砂岛',
    description: '日光矿物丝绸底板托起左右双悬浮亚克力玻璃岛，搭配弹性滑动胶囊、扫光按钮与灵动微交互。',
    tags: ['磨砂浮岛', '丝绸光影', '灵动弹簧'],
  },
] as const

export type SkinId = (typeof skins)[number]['id']

const STORAGE_KEY = 'koofr-ui-preferences'
const STORAGE_VERSION = 1
const defaultThemeId: ThemeId = 'koofr'
const defaultSkinId: SkinId = 'classic'
const themeIds = new Set<ThemeId>(themes.map((theme) => theme.id))
const skinIds = new Set<SkinId>(skins.map((skin) => skin.id))

interface StoredPreferences {
  version: number
  theme: ThemeId
  skin?: SkinId
  skinPrompted?: boolean
}

function readStoredPreferences(): StoredPreferences {
  try {
    const storedValue = window.localStorage.getItem(STORAGE_KEY)
    if (!storedValue) {
      return { version: STORAGE_VERSION, theme: defaultThemeId, skin: defaultSkinId }
    }

    const preferences = JSON.parse(storedValue) as Partial<StoredPreferences>
    if (preferences.version !== STORAGE_VERSION) {
      return { version: STORAGE_VERSION, theme: defaultThemeId, skin: defaultSkinId }
    }

    return {
      version: STORAGE_VERSION,
      theme: preferences.theme && themeIds.has(preferences.theme) ? preferences.theme : defaultThemeId,
      skin: preferences.skin && skinIds.has(preferences.skin) ? preferences.skin : defaultSkinId,
      skinPrompted: preferences.skinPrompted === true,
    }
  } catch {
    return { version: STORAGE_VERSION, theme: defaultThemeId, skin: defaultSkinId }
  }
}

function storeUiPreferences(patch: Partial<Omit<StoredPreferences, 'version'>>) {
  try {
    const current = readStoredPreferences()
    const next: StoredPreferences = {
      version: STORAGE_VERSION,
      theme: patch.theme ?? current.theme,
      skin: patch.skin ?? current.skin ?? defaultSkinId,
      ...(patch.skinPrompted ?? current.skinPrompted ? { skinPrompted: true } : {}),
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // The selected appearance still applies for this session when storage is unavailable.
  }
}

export function readStoredTheme(): ThemeId {
  return readStoredPreferences().theme
}

export function readStoredSkin(): SkinId {
  return readStoredPreferences().skin ?? defaultSkinId
}

export function hasPromptedSkinSelection(): boolean {
  return readStoredPreferences().skinPrompted === true
}

export function storeTheme(theme: ThemeId) {
  storeUiPreferences({ theme })
}

export function storeSkin(skin: SkinId, markPrompted = true) {
  storeUiPreferences({ skin, ...(markPrompted ? { skinPrompted: true } : {}) })
}

export function markSkinPrompted() {
  storeUiPreferences({ skinPrompted: true })
}
