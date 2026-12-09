import { Info } from 'lucide-react'
import type { AppVersionInfo } from '../../types/backend'

interface AboutSettingsProps {
  readonly versionInfo?: AppVersionInfo | null
  readonly onOpenExternalPage?: (page: 'homepage' | 'releases' | 'issues') => void
}

export function AboutSettings({ versionInfo, onOpenExternalPage }: AboutSettingsProps) {
  return (
    <section className="settings-section">
      <header className="settings-section__heading">
        <Info aria-hidden="true" />
        <div>
          <h3>关于 Suitcase</h3>
          <p>版本信息与项目链接。Suitcase 是非官方第三方客户端，与 Koofr d.o.o. 无关联。</p>
        </div>
      </header>
      {versionInfo ? (
        <div className="settings-about">
          <p>
            <strong>版本</strong>
            <span>{versionInfo.version}</span>
          </p>
          <p>
            <strong>许可证</strong>
            <span>{versionInfo.license}</span>
          </p>
          <p>
            <strong>项目主页</strong>
            <button type="button" onClick={() => onOpenExternalPage?.('homepage')}>
              {versionInfo.homepageUrl}
            </button>
          </p>
          <p>
            <strong>发布页</strong>
            <button type="button" onClick={() => onOpenExternalPage?.('releases')}>
              {versionInfo.releasesUrl}
            </button>
          </p>
          <p>
            <strong>反馈问题</strong>
            <button type="button" onClick={() => onOpenExternalPage?.('issues')}>
              {versionInfo.issuesUrl}
            </button>
          </p>
        </div>
      ) : (
        <p className="settings-note">版本信息暂不可用。</p>
      )}
    </section>
  )
}
