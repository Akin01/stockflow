import type { ReactNode } from 'react'
import { useLayoutEffect, useRef } from 'react'

export default function Modal({
  title,
  close,
  children,
  busy = false,
}: {
  title: string
  close: () => void
  children: ReactNode
  busy?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const backdropPress = useRef(false)

  useLayoutEffect(() => {
    const previousFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    const dialog = ref.current
    dialog?.showModal()
    return () => {
      dialog?.close()
      if (previousFocus?.isConnected) {
        previousFocus.focus()
      }
    }
  }, [])

  return (
    <dialog
      ref={ref}
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) close()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          if (!busy) close()
        }
      }}
      onMouseDown={(event) => {
        backdropPress.current = event.target === ref.current
      }}
      onClick={(event) => {
        const startedOnBackdrop = backdropPress.current
        backdropPress.current = false
        if (startedOnBackdrop && event.target === ref.current && !busy) {
          close()
        }
      }}
      aria-labelledby="dialog-title"
    >
      <div className="dialog-surface">
        <div className="dialog-head">
          <h2 id="dialog-title">{title}</h2>
          <button
            type="button"
            className="quiet"
            onClick={close}
            aria-label="Close dialog"
            disabled={busy}
          >
            Close
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}
