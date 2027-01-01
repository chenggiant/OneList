import type { AppSettings } from './domain'
import { DATE_FORMAT_PRESETS, DEFAULT_DATE_FORMAT } from './dates'
import { Icon } from './icons'
import { ModalFrame } from './Modal'

type Props = {
  settings: AppSettings
  onUpdate: (patch: Partial<AppSettings>) => void
  onClose: () => void
  fallbackFocus?: () => HTMLElement | null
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

export function SettingsModal({ settings, onUpdate, onClose, fallbackFocus }: Props) {
  const theme = settings.theme ?? 'light'
  const font = settings.font ?? 'sans'
  const density = settings.density ?? 'default'
  const dateFormat = settings.dateFormat ?? DEFAULT_DATE_FORMAT
  const timeFormat = settings.timeFormat ?? '24h'
  const weekStart = settings.weekStart ?? 'sunday'
  const imageThumbSize = settings.imageThumbnailSize ?? settings.imageThumbSize ?? 'big'
  const calendarEnabled = settings.calendarEnabled !== 'false'
  const calendarFoundDates = settings.calendarFoundDates !== 'false'
  const calendarFriendlyNames = settings.calendarFriendlyNames !== 'false'

  return (
    <ModalFrame
      role="dialog"
      ariaLabel="Settings"
      testId="settings-modal"
      className="confirm-dialog wf-settings-modal"
      onClose={onClose}
      fallbackFocus={fallbackFocus}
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

        <section className="wf-settings-group" aria-labelledby="settings-dates-label">
          <div className="wf-settings-label-row">
            <span id="settings-dates-label" className="wf-settings-label">Dates</span>
            <span className="wf-settings-desc">Customize how date tags are displayed and which day starts each week.</span>
          </div>
          <div className="wf-settings-profile-grid">
            <label className="wf-settings-field wf-settings-field-wide" htmlFor="setting-date-format">
              <span className="wf-settings-field-label">Date format</span>
              <select
                id="setting-date-format"
                className="wf-settings-input wf-settings-select"
                data-testid="setting-date-format"
                aria-label="Date format"
                value={dateFormat}
                onChange={(event) => onUpdate({ dateFormat: event.target.value })}
              >
                {DATE_FORMAT_PRESETS.map((preset) => (
                  <option key={preset.value} value={preset.value}>
                    {preset.label} ({preset.example})
                  </option>
                ))}
              </select>
            </label>
            <label className="wf-settings-field" htmlFor="setting-time-format">
              <span className="wf-settings-field-label">Time format</span>
              <select
                id="setting-time-format"
                className="wf-settings-input wf-settings-select"
                data-testid="setting-time-format"
                aria-label="Time format"
                value={timeFormat}
                onChange={(event) => onUpdate({ timeFormat: event.target.value as '12h' | '24h' })}
              >
                <option value="24h">24-hour (14:30)</option>
                <option value="12h">12-hour (2:30 PM)</option>
              </select>
            </label>
            <label className="wf-settings-field" htmlFor="setting-week-start">
              <span className="wf-settings-field-label">Week start</span>
              <select
                id="setting-week-start"
                className="wf-settings-input wf-settings-select"
                data-testid="setting-week-start"
                aria-label="Week start"
                value={weekStart}
                onChange={(event) => onUpdate({ weekStart: event.target.value as 'sunday' | 'monday' })}
              >
                <option value="sunday">Sunday</option>
                <option value="monday">Monday</option>
              </select>
            </label>
          </div>
        </section>

        <section className="wf-settings-group" aria-labelledby="settings-calendar-label">
          <div className="wf-settings-label-row">
            <span id="settings-calendar-label" className="wf-settings-label">Calendar</span>
            <span className="wf-settings-desc">Plan, journal, and take daily notes with a Calendar node and Today button.</span>
          </div>
          <div className="wf-settings-checks">
            <label className="wf-settings-check-row" htmlFor="setting-calendar-enabled">
              <span>Enable Calendar &amp; Today button</span>
              <input
                id="setting-calendar-enabled"
                type="checkbox"
                data-testid="setting-calendar-enabled"
                checked={calendarEnabled}
                onChange={(event) => onUpdate({ calendarEnabled: event.target.checked ? 'true' : 'false' })}
              />
            </label>
            <label className="wf-settings-check-row" htmlFor="setting-calendar-found-dates">
              <span>Show Found Dates inside daily notes</span>
              <input
                id="setting-calendar-found-dates"
                type="checkbox"
                data-testid="setting-calendar-found-dates"
                checked={calendarFoundDates}
                onChange={(event) => onUpdate({ calendarFoundDates: event.target.checked ? 'true' : 'false' })}
              />
            </label>
            <label className="wf-settings-check-row" htmlFor="setting-calendar-friendly-names">
              <span>Friendly day names (Yesterday, Today, Tomorrow)</span>
              <input
                id="setting-calendar-friendly-names"
                type="checkbox"
                data-testid="setting-calendar-friendly-names"
                checked={calendarFriendlyNames}
                onChange={(event) => onUpdate({ calendarFriendlyNames: event.target.checked ? 'true' : 'false' })}
              />
            </label>
          </div>
        </section>

        <section className="wf-settings-group" aria-labelledby="settings-images-label">
          <div className="wf-settings-label-row">
            <span id="settings-images-label" className="wf-settings-label">Images</span>
            <span className="wf-settings-desc">Choose the default thumbnail size for uploaded images.</span>
          </div>
          <label className="wf-settings-field" htmlFor="setting-image-thumbnail-size">
            <span className="wf-settings-field-label">Default image size</span>
            <select
              id="setting-image-thumbnail-size"
              className="wf-settings-input wf-settings-select"
              data-testid="setting-image-thumbnail-size"
              aria-label="Default image size"
              value={imageThumbSize}
              onChange={(event) => {
                const value = event.target.value as 'big' | 'small'
                onUpdate({ imageThumbnailSize: value, imageThumbSize: value })
              }}
            >
              <option value="big">Big (480px)</option>
              <option value="small">Small (200px)</option>
            </select>
          </label>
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
