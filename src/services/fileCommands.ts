import type { FavoriteFolder, KoofrMount, LocatedFile, CloudSearchPage, TrashItem, TrashList, RemoteFile } from '../types/backend'

type InvokeCommand = <T>(command: string, args?: Record<string, unknown>) => Promise<T>

export function createFileCommands(invoke: InvokeCommand) {
  return {
    listMounts(refresh = false) {
      return invoke<KoofrMount[]>('list_mounts', { refresh })
    },

    listFiles(mountId: string, path = '/', refresh = false) {
      return invoke<RemoteFile[]>('list_files', { mountId, path, refresh })
    },

    listFavoriteFolders() {
      return invoke<{ folders: FavoriteFolder[] }>('list_favorite_folders')
        .then((result) => result.folders)
    },

    addFavoriteFolder(mountId: string, path: string, name: string) {
      return invoke<{ folders: FavoriteFolder[] }>('add_favorite_folder', { mountId, path, name })
        .then((result) => result.folders)
    },

    removeFavoriteFolder(mountId: string, path: string) {
      return invoke<{ folders: FavoriteFolder[] }>('remove_favorite_folder', { mountId, path })
        .then((result) => result.folders)
    },

    listRecent(refresh = false) {
      return invoke<LocatedFile[]>('list_recent', { refresh })
    },

    listShared(refresh = false) {
      return invoke<LocatedFile[]>('list_shared', { refresh })
    },

    listTrash(refresh = false) {
      return invoke<TrashList>('list_trash', { refresh })
    },

    restoreTrash(files: TrashItem[]) {
      return invoke<void>('restore_trash', {
        files: files.map(({ mountId, path }) => ({ mountId, path })),
      })
    },

    restoreAllTrash() {
      return invoke<void>('restore_trash', { files: [] })
    },

    emptyTrash(confirmation: string) {
      return invoke<void>('empty_trash', { confirmation })
    },

    searchFiles(query: string, mountId: string | null, folder: string | null, offset: number) {
      return invoke<CloudSearchPage>('search_files', { query, mountId, folder, offset })
    },

    createFolder(mountId: string, parentPath: string, name: string) {
      return invoke<void>('create_folder', { mountId, parentPath, name })
    },

    renameEntry(mountId: string, path: string, newName: string) {
      return invoke<void>('rename_entry', { mountId, path, newName })
    },

    moveEntry(
      mountId: string,
      path: string,
      destinationMountId: string,
      destinationDirectory: string,
    ) {
      return invoke<void>('move_entry', {
        mountId,
        path,
        destinationMountId,
        destinationDirectory,
      })
    },

    copyEntry(
      mountId: string,
      path: string,
      destinationMountId: string,
      destinationDirectory: string,
    ) {
      return invoke<void>('copy_entry', {
        mountId,
        path,
        destinationMountId,
        destinationDirectory,
      })
    },

    deleteEntry(mountId: string, path: string) {
      return invoke<void>('delete_entry', { mountId, path })
    },
  }
}
