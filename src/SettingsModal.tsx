import type { AppSettings } from './domain'
import { Icon } from './icons'
import { ModalFrame } from './Modal'

type Props = {
  settings: AppSettings
  onUpdate: (patch: Partial<AppSettings>) => void
  onClose: () => void
}

const THEME_OPTIONS: ReadonlyArray<{ value: NonNullable<AppSettings['theme']>; label: string }> = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
]

const FONT_OPTIONS: ReadonlyArray<{ value: NonNullable<AppSettings['font']>; label: string }> = [
  { value: 'sans', label: 'Sans' },
  { value: 'serif', label: 'Serif' },
  { value: 'mono', label: 'Mono' },
]

const DENSITY_OPTIONS: ReadonlyArray<{ value: NonNullable<AppSettings['density']>; label: string }> = [
  { value: 'compact', label: 'Compact' },
  { value: 'default', label: 'Default' },
  { value: 'comfortable', label: 'Comfortable' },
]

export function SettingsModal({ settings, onUpdate, onClose }: Props) {
  const theme = settings.theme ?? 'light'
  const font = settings.font ?? 'sans'
  const density = settings.density ?? 'default'

  return (
    <ModalFrame
      role="dialog"
      ariaLabel="Settings"
      testId="settings-modal"
      className="confirm-dialog wf-settings-modal"
      onClose={onClose}
    >
      <header className="wf-settings-header">
        <span>Settings</span>
        <button
          type="button"
          className="wf-icon-btn wf-settings-close"
          data-testid="settings-close"
          aria-label="Close settings"
          title="Close settings"
          onClick={onClose}
        >
          <Icon name="close" size={16} />
        </button>
      </header>

      <div className="wf-settings-body">
        <section className="wf-settings-group" aria-labelledby="settings-theme-label">
          <div className="wf-settings-label-row">
            <span id="settings-theme-label" className="wf-settings-label">Theme</span>
            <span className="wf-settings-desc">Choose light, dark, or match your system appearance.</span>
          </div>
          <div className="wf-settings-segment" role="group" aria-labelledby="settings-theme-label">
            {THEME_OPTIONS.map((option) => {
              const active = theme === option.value
              return (
                <button
                  key={option.value}
                  type="button"
                  className={'wf-settings-segment-btn' + (active ? ' active' : '')}
                  data-testid={`setting-theme-${option.value}`}
                  aria-pressed={active}
                  onClick={() => onUpdate({ theme: option.value })}
                >
                  {option.label}
                </button>
              )
            })}
          </div>
        </section>

        <section className="wf-settings-group" aria-labelledby="settings-font-label">
          <div className="wf-settings-label-row">
            <span id="settings-font-label" className="wf-settings-label">Font</span>
            <span className="wf-settings-desc">Adjust the typeface used across your outline.</span>
          </div>
          <div className="wf-settings-segment" role="group" aria-labelledby="settings-font-label">
            {FONT_OPTIONS.map((option) => {
              const active = font === option.value
              return (
                <button
                  key={option.value}
                  type="button"
                  className={'wf-settings-segment-btn' + (active ? ' active' : '')}
                  data-testid={`setting-font-${option.value}`}
                  aria-pressed={active}
                  onClick={() => onUpdate({ font: option.value })}
                >
                  {option.label}
                </button>
              )
            })}
          </div>
        </section>

        <section className="wf-settings-group" aria-labelledby="settings-density-label">
          <div className="wf-settings-label-row">
            <span id="settings-density-label" className="wf-settings-label">Density</span>
            <span className="wf-settings-desc">Control row spacing and reading rhythm.</span>
          </div>
          <div className="wf-settings-segment" role="group" aria-labelledby="settings-density-label">
            {DENSITY_OPTIONS.map((option) => {
              const active = density === option.value
              return (
                <button
                  key={option.value}
                  type="button"
                  className={'wf-settings-segment-btn' + (active ? ' active' : '')}
                  data-testid={`setting-density-${option.value}`}
                  aria-pressed={active}
                  onClick={() => onUpdate({ density: option.value })}
                >
                  {option.label}
                </button>
              )
            })}
          </div>
        </section>

        <section className="wf-settings-group" aria-labelledby="settings-profile-label">
          <div className="wf-settings-label-row">
            <span id="settings-profile-label" className="wf-settings-label">Profile (Template Variables)</span>
            <span className="wf-settings-desc">
              Used when expanding {'{{user_name}}'}, {'{{user_email}}'}, {'{{user_mention}}'}, and {'{{user_initials}}'} in templates.
            </span>
          </div>
          <div className="wf-settings-profile-grid">
            <label className="wf-settings-field" htmlFor="setting-user-name">
              <span className="wf-settings-field-label">User name</span>
              <input
                id="setting-user-name"
                type="text"
                className="wf-settings-input"
                data-testid="setting-user-name"
                placeholder="Jane Doe"
                value={settings.userName ?? ''}
                onChange={(event) => onUpdate({ userName: event.target.value })}
              />
            </label>
            <label className="wf-settings-field" htmlFor="setting-user-email">
              <span className="wf-settings-field-label">Email</span>
              <input
                id="setting-user-email"
                type="email"
                className="wf-settings-input"
                data-testid="setting-user-email"
                placeholder="jane@example.com"
                value={settings.userEmail ?? ''}
                onChange={(event) => onUpdate({ userEmail: event.target.value })}
              />
            </label>
            <label className="wf-settings-field" htmlFor="setting-user-initials">
              <span className="wf-settings-field-label">Initials</span>
              <input
                id="setting-user-initials"
                type="text"
                className="wf-settings-input"
                data-testid="setting-user-initials"
                placeholder="JD"
                maxLength={8}
                value={settings.userInitials ?? ''}
                onChange={(event) => onUpdate({ userInitials: event.target.value })}
              />
            </label>
          </div>
        </section>
      </div>
    </ModalFrame>
  )
}
