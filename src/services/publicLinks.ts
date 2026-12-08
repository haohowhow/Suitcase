import { invoke } from '@tauri-apps/api/core'
import type {
  CreatePublicLinkOptions,
  PublicLink,
  PublicLinkKind,
  PublicLinkPasswordUpdate,
  PublicLinkValidityUpdate,
} from '../types/backend'

export const publicLinks = {
  list(mountId: string) {
    return invoke<PublicLink[]>('list_public_links', { mountId })
  },

  create(mountId: string, path: string, options: CreatePublicLinkOptions) {
    return invoke<PublicLink>('create_public_link', { mountId, path, options })
  },

  remove(mountId: string, linkId: string, kind: PublicLinkKind) {
    return invoke<void>('delete_public_link', { mountId, linkId, kind })
  },

  updateValidity(
    mountId: string,
    linkId: string,
    kind: PublicLinkKind,
    validity: PublicLinkValidityUpdate,
  ) {
    return invoke<PublicLink>('update_public_link_validity', {
      mountId,
      linkId,
      kind,
      validity,
    })
  },

  updatePassword(
    mountId: string,
    linkId: string,
    kind: PublicLinkKind,
    password: PublicLinkPasswordUpdate,
  ) {
    return invoke<PublicLink>('update_public_link_password', {
      mountId,
      linkId,
      kind,
      password,
    })
  },
}
