import { beforeEach, describe, expect, it } from 'vitest'
import {
  hasPromptedSkinSelection,
  markSkinPrompted,
  readStoredSkin,
  readStoredTheme,
  storeSkin,
  storeTheme,
} from './theme'

const STORAGE_KEY = 'koofr-ui-preferences'

describe('theme and skin preferences', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('defaults safely and treats legacy stored theme preferences as unprompted classic skin', () => {
    expect(readStoredTheme()).toBe('koofr')
    expect(readStoredSkin()).toBe('classic')
    expect(hasPromptedSkinSelection()).toBe(false)

    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, theme: 'ocean' }))
    expect(readStoredTheme()).toBe('ocean')
    expect(readStoredSkin()).toBe('classic')
    expect(hasPromptedSkinSelection()).toBe(false)
  })

  it('supports live previewing skin without marking prompted, then preserves both theme and skin once confirmed', () => {
    storeTheme('ocean')
    storeSkin('aurora', false)

    expect(readStoredTheme()).toBe('ocean')
    expect(readStoredSkin()).toBe('aurora')
    expect(hasPromptedSkinSelection()).toBe(false)

    markSkinPrompted()
    expect(hasPromptedSkinSelection()).toBe(true)

    storeTheme('iris')
    expect(readStoredTheme()).toBe('iris')
    expect(readStoredSkin()).toBe('aurora')
    expect(hasPromptedSkinSelection()).toBe(true)
  })

  it('falls back to defaults on corrupted or mismatched storage payloads', () => {
    window.localStorage.setItem(STORAGE_KEY, '{broken-json')
    expect(readStoredTheme()).toBe('koofr')
    expect(readStoredSkin()).toBe('classic')
    expect(hasPromptedSkinSelection()).toBe(false)

    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 99, theme: 'berry', skin: 'aurora', skinPrompted: true }))
    expect(readStoredTheme()).toBe('koofr')
    expect(readStoredSkin()).toBe('classic')
    expect(hasPromptedSkinSelection()).toBe(false)
  })
})
