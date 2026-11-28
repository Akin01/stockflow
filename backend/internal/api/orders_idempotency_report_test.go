package api

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

func keyedOrder(h http.Handler, key, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("POST", "/api/orders", strings.NewReader(body))
	r.Header.Set("Idempotency-Key", key)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func TestIdempotentConcurrentOrdersAndReplay(t *testing.T) {
	db, h := testServer(t)
	addProduct(t, db, "A", 10)
	addProduct(t, db, "B", 10)
	const body = `{"customer":" Test ","items":[{"sku":"B","qty":1},{"sku":"A","qty":2}]}`
	const normalized = `{"customer":"Test","items":[{"sku":" A ","qty":2},{"sku":"B","qty":1}]}`
	const n = 8
	responses := make([]*httptest.ResponseRecorder, n)
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := range responses {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			responses[i] = keyedOrder(h, "same", body)
		}(i)
	}
	close(start)
	wg.Wait()
	for _, w := range responses {
		if w.Code != 201 || w.Body.String() != responses[0].Body.String() {
			t.Fatalf("unexpected replay: %d %s", w.Code, w.Body.String())
		}
	}
	var order struct {
		ID int64 `json:"id"`
	}
	if err := json.Unmarshal(responses[0].Body.Bytes(), &order); err != nil {
		t.Fatal(err)
	}
	var orders, movements, stock int
	if err := db.QueryRow(`SELECT (SELECT count(*) FROM sales_orders), (SELECT count(*) FROM stock_movements), (SELECT stock FROM products WHERE sku='A')`).Scan(&orders, &movements, &stock); err != nil {
		t.Fatal(err)
	}
	if orders != 1 || movements != 2 || stock != 8 {
		t.Fatalf("orders=%d movements=%d stock=%d", orders, movements, stock)
	}
	w := keyedOrder(h, "same", `{"customer":"Other","items":[{"sku":"A","qty":2}]}`)
	if w.Code != 409 || !strings.Contains(w.Body.String(), "IDEMPOTENCY_KEY_REUSED") {
		t.Fatalf("mismatch: %d %s", w.Code, w.Body.String())
	}
	w = request(t, h, "POST", fmt.Sprintf("/api/orders/%d/cancel", order.ID), "")
	if w.Code != 200 {
		t.Fatalf("cancel: %d %s", w.Code, w.Body.String())
	}
	w = keyedOrder(New(db), "same", normalized)
	if w.Code != 201 || w.Body.String() != responses[0].Body.String() {
		t.Fatalf("replay after cancellation: %d %s", w.Code, w.Body.String())
	}
}

func TestIdempotencyFailureCanRetry(t *testing.T) {
	db, h := testServer(t)
	addProduct(t, db, "A", 1)
	body := `{"customer":"Test","items":[{"sku":"A","qty":2}]}`
	w := keyedOrder(h, "retry", body)
	if w.Code != 409 {
		t.Fatalf("failure: %d %s", w.Code, w.Body.String())
	}
	var keys, orders int
	if err := db.QueryRow(`SELECT (SELECT count(*) FROM order_idempotency), (SELECT count(*) FROM sales_orders)`).Scan(&keys, &orders); err != nil {
		t.Fatal(err)
	}
	if keys != 0 || orders != 0 {
		t.Fatalf("keys=%d orders=%d", keys, orders)
	}
	if _, err := db.Exec(`UPDATE products SET stock=2 WHERE sku='A'`); err != nil {
		t.Fatal(err)
	}
	w = keyedOrder(h, "retry", body)
	if w.Code != 201 {
		t.Fatalf("retry: %d %s", w.Code, w.Body.String())
	}
}

func TestDailySalesJakartaBoundariesAndCancellation(t *testing.T) {
	db, h := testServer(t)
	insertReportOrder(t, db, "2025-01-01T16:59:59Z", "CREATED", "1")
	insertReportOrder(t, db, "2025-01-01T17:00:00Z", "CREATED", "9223372036854775807")
	insertReportOrder(t, db, "2025-01-02T16:59:59Z", "CREATED", "9223372036854775807")
	insertReportOrder(t, db, "2025-01-02T12:00:00Z", "CANCELLED", "100")
	insertReportOrder(t, db, "2025-01-02T17:00:00Z", "CREATED", "1")
	w := request(t, h, "GET", "/api/reports/daily-sales?date=2025-01-02", "")
	var report struct {
		Date       string `json:"date"`
		OrderCount int    `json:"order_count"`
		Total      string `json:"total"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &report); err != nil {
		t.Fatal(err)
	}
	if w.Code != 200 || report.Date != "2025-01-02" || report.OrderCount != 2 || report.Total != "18446744073709551614" {
		t.Fatalf("report: %d %s", w.Code, w.Body.String())
	}
	w = request(t, h, "GET", "/api/reports/daily-sales?date=2025-01-04", "")
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"total":"0"`) {
		t.Fatalf("empty: %d %s", w.Code, w.Body.String())
	}
	for _, query := range []string{"", "?date=2025-02-29", "?date=2025-1-02", "?date=0000-01-01"} {
		w = request(t, h, "GET", "/api/reports/daily-sales"+query, "")
		if w.Code != 400 || !strings.Contains(w.Body.String(), "VALIDATION_ERROR") {
			t.Fatalf("invalid %q: %d %s", query, w.Code, w.Body.String())
		}
	}
}

func insertReportOrder(t *testing.T, db *sql.DB, created, status, total string) {
	t.Helper()
	if _, err := db.Exec(`INSERT INTO sales_orders(customer,status,total,created_at) VALUES('Test',$1,$2::text::bigint,$3::text::timestamptz)`, status, total, created); err != nil {
		t.Fatal(err)
	}
}
