import { createPortal } from 'react-dom'
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { Attachment } from '../domain'
import { Icon } from '../icons'
import { focusFirstFocusable, trapTabKey } from '../Modal'

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}\u00a0B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}\u00a0KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)}\u00a0MB`
}

function isImage(attachment: Attachment): boolean {
  return attachment.mimeType.startsWith('image/') && attachment.mimeType !== 'image/svg+xml'
}

function isPdf(attachment: Attachment): boolean {
  return attachment.mimeType === 'application/pdf' || attachment.filename.toLowerCase().endsWith('.pdf')
}

function defaultWidthForThumbnailSize(size: 'big' | 'small' = 'big'): number {
  return size === 'small' ? 200 : 480
}

type ItemProps = {
  attachment: Attachment
  imageThumbnailSize?: 'big' | 'small'
  onResize: (attachmentId: string, width: number) => void
  onDelete: (attachmentId: string) => void
  onOpenLightbox: (attachment: Attachment) => void
  onOpenSettings?: () => void
}

function ImageAttachmentCard({
  attachment,
  imageThumbnailSize = 'big',
  onResize,
  onDelete,
  onOpenLightbox,
  onOpenSettings,
}: ItemProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [draftWidth, setDraftWidth] = useState<number | null>(null)
  const resizeCleanupRef = useRef<(() => void) | null>(null)
  const defaultWidth = defaultWidthForThumbnailSize(imageThumbnailSize)
  const effectiveWidth = draftWidth ?? attachment.displayWidth ?? defaultWidth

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
      if (latest !== (attachment.displayWidth ?? defaultWidth)) onResize(attachment.id, latest)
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
      data-thumbnail-size={imageThumbnailSize}
      style={{ width: `min(100%, ${effectiveWidth}px)` }}
    >
      <div className="image-viewer" onDoubleClick={() => onOpenLightbox(attachment)}>
        <img
          src={attachment.url}
          alt={attachment.filename}
          width={attachment.imageWidth ?? undefined}
          height={attachment.imageHeight ?? undefined}
          style={
            attachment.imageWidth && attachment.imageHeight
              ? { aspectRatio: `${attachment.imageWidth} / ${attachment.imageHeight}` }
              : undefined
          }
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
              {onOpenSettings && (
                <button
                  type="button"
                  data-testid="image-menu-settings"
                  onClick={() => {
                    setMenuOpen(false)
                    onOpenSettings()
                  }}
                >
                  <Icon name="sliders" size={14} /> Settings
                </button>
              )}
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

function PdfAttachmentCard({
  attachment,
  onOpenViewer,
  onDelete,
}: {
  attachment: Attachment
  onOpenViewer: (attachment: Attachment) => void
  onDelete: (attachmentId: string) => void
}) {
  return (
    <div
      className="wf-pdf-card"
      data-testid="pdf-preview-card"
      data-attachment-id={attachment.id}
    >
      <button
        type="button"
        className="wf-pdf-cover"
        data-testid="pdf-cover-trigger"
        aria-label={`Preview PDF ${attachment.filename}`}
        onClick={() => onOpenViewer(attachment)}
      >
        <div className="wf-pdf-cover-sheet">
          <span className="wf-pdf-badge">PDF</span>
          <Icon name="doc" size={26} />
          <span className="wf-pdf-cover-hint">Click to view</span>
        </div>
      </button>
      <div className="wf-pdf-meta">
        <button
          type="button"
          className="wf-pdf-title"
          title={attachment.filename}
          onClick={() => onOpenViewer(attachment)}
        >
          {attachment.filename}
        </button>
        <span className="wf-file-size">{formatSize(attachment.sizeBytes)}</span>
        <div className="wf-pdf-actions">
          <button
            type="button"
            className="wf-file-action"
            data-testid="pdf-expand-button"
            aria-label={`Open ${attachment.filename}`}
            title="View PDF"
            onClick={() => onOpenViewer(attachment)}
          >
            <Icon name="expandFull" size={14} />
          </button>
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
      </div>
    </div>
  )
}

export function PdfViewerModal({
  attachment,
  onClose,
  onDelete,
}: {
  attachment: Attachment
  onClose: () => void
  onDelete?: (attachmentId: string) => void
}) {
  const modalRef = useRef<HTMLDivElement>(null)
  const inlineUrl = `/api/attachments/${encodeURIComponent(attachment.id)}/file?inline=1`

  useLayoutEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    focusFirstFocusable(modalRef.current)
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
      trapTabKey(event, modalRef.current)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  return createPortal(
    <div
      ref={modalRef}
      className="wf-lightbox wf-pdf-viewer-modal"
      data-testid="pdf-viewer-modal"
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
            href={inlineUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="wf-lightbox-btn"
            title="Open in new tab"
            aria-label="Open PDF in new tab"
          >
            <Icon name="external" size={16} />
          </a>
          <a
            href={attachment.url + '?download=1'}
            download={attachment.filename}
            className="wf-lightbox-btn"
            data-testid="pdf-viewer-download"
            title="Download"
            aria-label="Download PDF"
          >
            <Icon name="download" size={16} />
          </a>
          {onDelete && (
            <button
              type="button"
              className="wf-lightbox-btn"
              title="Delete"
              aria-label="Delete PDF"
              onClick={() => {
                onDelete(attachment.id)
                onClose()
              }}
            >
              <Icon name="trash" size={16} />
            </button>
          )}
          <button
            type="button"
            className="wf-lightbox-btn"
            data-testid="pdf-viewer-close"
            title="Close"
            aria-label="Close PDF viewer"
            onClick={onClose}
          >
            <Icon name="close" size={18} />
          </button>
        </div>
      </div>
      <div
        className="wf-pdf-viewer-stage"
        onClick={event => {
          if (event.target === event.currentTarget) onClose()
        }}
      >
        <iframe
          className="wf-pdf-viewer-frame"
          data-testid="pdf-viewer-frame"
          src={inlineUrl}
          title={attachment.filename}
        />
      </div>
    </div>,
    document.body,
  )
}

export function AttachmentsView({
  attachments,
  imageThumbnailSize = 'big',
  onResize,
  onDelete,
  onOpenLightbox,
  onOpenPdf,
  onOpenSettings,
}: {
  attachments: readonly Attachment[]
  imageThumbnailSize?: 'big' | 'small'
  onResize: (attachmentId: string, width: number) => void
  onDelete: (attachmentId: string) => void
  onOpenLightbox: (attachment: Attachment) => void
  onOpenPdf?: (attachment: Attachment) => void
  onOpenSettings?: () => void
}) {
  const [activePdf, setActivePdf] = useState<Attachment | null>(null)
  if (!attachments.length) return null

  function handleOpenPdf(attachment: Attachment) {
    if (onOpenPdf) onOpenPdf(attachment)
    else setActivePdf(attachment)
  }

  return (
    <>
      <div className="file-preview" data-testid="file-preview">
        {attachments.map(attachment =>
          isImage(attachment) ? (
            <ImageAttachmentCard
              key={attachment.id}
              attachment={attachment}
              imageThumbnailSize={imageThumbnailSize}
              onResize={onResize}
              onDelete={onDelete}
              onOpenLightbox={onOpenLightbox}
              onOpenSettings={onOpenSettings}
            />
          ) : isPdf(attachment) ? (
            <PdfAttachmentCard
              key={attachment.id}
              attachment={attachment}
              onOpenViewer={handleOpenPdf}
              onDelete={onDelete}
            />
          ) : (
            <FileAttachmentCard key={attachment.id} attachment={attachment} onDelete={onDelete} />
          ),
        )}
      </div>
      {activePdf && (
        <PdfViewerModal
          attachment={activePdf}
          onClose={() => setActivePdf(null)}
          onDelete={onDelete}
        />
      )}
    </>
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
