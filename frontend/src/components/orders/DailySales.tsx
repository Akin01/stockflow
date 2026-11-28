import { useEffect, useState } from 'react'
import { api } from '../../api'
import type { DailySales as DailySalesReport } from '../../types'
import { money } from '../../validation'
import { message } from '../shared/format'

function jakartaDate(): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date())
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')}`
}

export default function DailySales({
  refreshVersion,
}: {
  refreshVersion: number
}) {
  const [date, setDate] = useState(jakartaDate)
  const [retry, setRetry] = useState(0)
  const [report, setReport] = useState<DailySalesReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let current = true
    if (!date) {
      setLoading(false)
      setError('')
      return () => {
        current = false
      }
    }

    setLoading(true)
    setError('')
    api
      .dailySales(date)
      .then(
        (result) => {
          if (current) setReport(result)
        },
        (err: unknown) => {
          if (current) setError(message(err))
        },
      )
      .finally(() => {
        if (current) setLoading(false)
      })

    return () => {
      current = false
    }
  }, [date, refreshVersion, retry])

  const today = jakartaDate()

  return (
    <section className="daily-sales" aria-labelledby="daily-sales-title">
      <div>
        <h2 id="daily-sales-title">Daily sales</h2>
        <div className="daily-sales-controls">
          <label>
            Date (Jakarta time)
            <input
              type="date"
              value={date}
              onChange={(event) => setDate(event.target.value)}
            />
          </label>
          {date !== today && (
            <button
              type="button"
              className="secondary"
              onClick={() => setDate(today)}
            >
              Today
            </button>
          )}
        </div>
      </div>
      {!date ? (
        <p>Select a date to view sales.</p>
      ) : loading || (!error && report?.date !== date) ? (
        <p role="status">Loading daily sales...</p>
      ) : error ? (
        <div role="alert">
          <p>Could not load daily sales: {error}</p>
          <button
            type="button"
            className="link"
            onClick={() => setRetry((value) => value + 1)}
          >
            Retry
          </button>
        </div>
      ) : (
        report && (
          <div className="daily-sales-result" aria-live="polite">
            {report.order_count === 0 ? (
              <p>No orders on this date.</p>
            ) : (
              <p>
                {report.order_count}{' '}
                {report.order_count === 1 ? 'order' : 'orders'}
              </p>
            )}
            <strong>{money(report.total)}</strong>
          </div>
        )
      )}
    </section>
  )
}
