import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { Attachment } from '../domain'
import { Icon } from '../icons'
import { focusFirstFocusable, trapTabKey } from '../Modal'

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function isImage(attachment: Attachment): boolean {
  return attachment.mimeType.startsWith('image/') && attachment.mimeType !== 'image/svg+xml'
}

type ItemProps = {
  attachment: Attachment
  onResize: (attachmentId: string, width: number) => void
  onDelete: (attachmentId: string) => void
  onOpenLightbox: (attachment: Attachment) => void
}

function ImageAttachmentCard({ attachment, onResize, onDelete, onOpenLightbox }: ItemProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [draftWidth, setDraftWidth] = useState<number | null>(null)
  const resizeCleanupRef = useRef<(() => void) | null>(null)
  const effectiveWidth = draftWidth ?? attachment.displayWidth ?? 480

  useEffect(() => () => {
    resizeCleanupRef.current?.()
    resizeCleanupRef.current = null
  }, [])

  useEffect(() => {
    if (!menuOpen) return
    const close = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Element && target.closest('.image-menu-wrap')) return
      setMenuOpen(false)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [menuOpen])

  function beginResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    resizeCleanupRef.current?.()
    const startX = event.clientX
    const startWidth = effectiveWidth
    let latest = startWidth
    let finished = false

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onFinish, true)
      window.removeEventListener('pointercancel', onCancel, true)
      window.removeEventListener('blur', onCancel)
      if (resizeCleanupRef.current === cleanup) resizeCleanupRef.current = null
    }
    const onMove = (moveEvent: PointerEvent) => {
      latest = Math.max(120, Math.min(1000, Math.round(startWidth + (moveEvent.clientX - startX))))
      setDraftWidth(latest)
    }
    const onFinish = () => {
      if (finished) return
      finished = true
      cleanup()
      setDraftWidth(null)
      if (latest !== (attachment.displayWidth ?? 480)) onResize(attachment.id, latest)
    }
    const onCancel = () => {
      if (finished) return
      finished = true
      cleanup()
      setDraftWidth(null)
    }
    resizeCleanupRef.current = cleanup
    window.addEventListener('pointermove', onMove, true)
    window.addEventListener('pointerup', onFinish, true)
    window.addEventListener('pointercancel', onCancel, true)
    window.addEventListener('blur', onCancel)
  }

  return (
    <div
      className="wf-image-slot"
      data-testid="attachment-item"
      data-attachment-id={attachment.id}
      style={{ width: `min(100%, ${effectiveWidth}px)` }}
    >
      <div className="image-viewer" onDoubleClick={() => onOpenLightbox(attachment)}>
        <img
          src={attachment.url}
          alt={attachment.filename}
          draggable={false}
          data-testid="attachment-image"
        />
        <div className="image-menu-wrap">
          <button
            type="button"
            className="image-menu-btn"
            data-testid="attachment-expand-button"
            aria-label="Expand image"
            title="Expand image"
            onClick={event => {
              event.stopPropagation()
              onOpenLightbox(attachment)
            }}
          >
            <Icon name="expandFull" size={14} />
          </button>
          <button
            type="button"
            className="image-menu-btn"
            data-testid="attachment-menu-button"
            aria-label="Image options"
            title="Image options"
            aria-expanded={menuOpen}
            onClick={event => {
              event.stopPropagation()
              setMenuOpen(previous => !previous)
            }}
          >
            <Icon name="moreVertical" size={16} />
          </button>
          {menuOpen && (
            <div className="wf-attachment-menu" data-testid="attachment-menu">
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false)
                  onOpenLightbox(attachment)
                }}
              >
                <Icon name="expandFull" size={14} /> Show full-screen
              </button>
              <a
                href={attachment.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setMenuOpen(false)}
              >
                <Icon name="external" size={14} /> View original
              </a>
              <a
                href={attachment.url + '?download=1'}
                download={attachment.filename}
                onClick={() => setMenuOpen(false)}
              >
                <Icon name="download" size={14} /> Download
              </a>
              <button
                type="button"
                className="danger"
                onClick={() => {
                  setMenuOpen(false)
                  onDelete(attachment.id)
                }}
              >
                <Icon name="trash" size={14} /> Delete
              </button>
            </div>
          )}
        </div>
        <div
          className="image-resize-handle"
          data-testid="attachment-resize-handle"
          title="Drag to resize image"
          onPointerDown={beginResize}
        />
      </div>
    </div>
  )
}

function FileAttachmentCard({
  attachment,
  onDelete,
}: {
  attachment: Attachment
  onDelete: (attachmentId: string) => void
}) {
  return (
    <div
      className="wf-file-card"
      data-testid="attachment-item"
      data-attachment-id={attachment.id}
    >
      <Icon name="doc" size={16} />
      <a
        className="wf-file-name"
        href={attachment.url + '?download=1'}
        download={attachment.filename}
        title={attachment.filename}
      >
        {attachment.filename}
      </a>
      <span className="wf-file-size">{formatSize(attachment.sizeBytes)}</span>
      <a
        className="wf-file-action"
        href={attachment.url + '?download=1'}
        download={attachment.filename}
        aria-label={`Download ${attachment.filename}`}
        title="Download"
      >
        <Icon name="download" size={14} />
      </a>
      <button
        type="button"
        className="wf-file-action danger"
        data-testid="attachment-delete-button"
        aria-label={`Delete ${attachment.filename}`}
        title="Delete"
        onClick={() => onDelete(attachment.id)}
      >
        <Icon name="trash" size={14} />
      </button>
    </div>
  )
}

export function AttachmentsView({
  attachments,
  onResize,
  onDelete,
  onOpenLightbox,
}: {
  attachments: readonly Attachment[]
  onResize: (attachmentId: string, width: number) => void
  onDelete: (attachmentId: string) => void
  onOpenLightbox: (attachment: Attachment) => void
}) {
  if (!attachments.length) return null
  return (
    <div className="file-preview" data-testid="file-preview">
      {attachments.map(attachment =>
        isImage(attachment) ? (
          <ImageAttachmentCard
            key={attachment.id}
            attachment={attachment}
            onResize={onResize}
            onDelete={onDelete}
            onOpenLightbox={onOpenLightbox}
          />
        ) : (
          <FileAttachmentCard key={attachment.id} attachment={attachment} onDelete={onDelete} />
        ),
      )}
    </div>
  )
}

export function ImageLightbox({
  attachment,
  onClose,
  onDelete,
}: {
  attachment: Attachment
  onClose: () => void
  onDelete: (attachmentId: string) => void
}) {
  const lightboxRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    focusFirstFocusable(lightboxRef.current)
    return () => {
      if (previous && previous !== document.body && previous.isConnected) previous.focus()
    }
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
        return
      }
      trapTabKey(event, lightboxRef.current)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  return (
    <div
      ref={lightboxRef}
      className="wf-lightbox"
      data-testid="image-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={attachment.filename}
      onClick={event => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="wf-lightbox-bar">
        <span className="wf-lightbox-title">{attachment.filename}</span>
        <div className="wf-lightbox-actions">
          <a
            href={attachment.url}
            target="_blank"
            rel="noopener noreferrer"
            className="wf-lightbox-btn"
            title="View original"
            aria-label="View original"
          >
            <Icon name="external" size={16} />
          </a>
          <a
            href={attachment.url + '?download=1'}
            download={attachment.filename}
            className="wf-lightbox-btn"
            title="Download"
            aria-label="Download"
          >
            <Icon name="download" size={16} />
          </a>
          <button
            type="button"
            className="wf-lightbox-btn"
            title="Delete"
            aria-label="Delete image"
            onClick={() => {
              onDelete(attachment.id)
              onClose()
            }}
          >
            <Icon name="trash" size={16} />
          </button>
          <button
            type="button"
            className="wf-lightbox-btn"
            data-testid="lightbox-close"
            title="Close"
            aria-label="Close full-screen preview"
            onClick={onClose}
          >
            <Icon name="close" size={18} />
          </button>
        </div>
      </div>
      <div
        className="wf-lightbox-stage"
        onClick={event => {
          if (event.target === event.currentTarget) onClose()
        }}
      >
        <img src={attachment.url} alt={attachment.filename} />
      </div>
    </div>
  )
}
