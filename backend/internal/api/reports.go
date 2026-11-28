package api

import (
	"net/http"
	"time"
)

func (s *server) dailySales(w http.ResponseWriter, r *http.Request) {
	date := r.URL.Query().Get("date")
	day, err := time.Parse("2006-01-02", date)
	if err != nil || day.Format("2006-01-02") != date || day.Year() == 0 {
		failure(w, 400, "VALIDATION_ERROR", "date must be a valid YYYY-MM-DD date")
		return
	}
	start := time.Date(day.Year(), day.Month(), day.Day(), 0, 0, 0, 0, time.FixedZone("WIB", 7*60*60))
	var count int64
	var total string
	err = s.db.QueryRowContext(r.Context(), `SELECT count(*), COALESCE(sum(total), 0)::text FROM sales_orders WHERE status='CREATED' AND created_at >= $1 AND created_at < $2`, start, start.AddDate(0, 0, 1)).Scan(&count, &total)
	if err != nil {
		internal(w, err)
		return
	}
	jsonResponse(w, 200, map[string]interface{}{"date": date, "order_count": count, "total": total})
}
