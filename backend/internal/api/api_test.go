package api

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"stockflow/backend/internal/models"

	"github.com/jackc/pgx/v5"
	_ "github.com/jackc/pgx/v5/stdlib"
)

var schemaCounter atomic.Uint64

func testServer(t *testing.T) (*sql.DB, http.Handler) {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set TEST_DATABASE_URL to run PostgreSQL integration tests")
	}

	admin, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}

	schema := fmt.Sprintf("stockflow_test_%d_%d", time.Now().UnixNano(), schemaCounter.Add(1))
	quoted := pgx.Identifier{schema}.Sanitize()
	if _, err = admin.Exec("CREATE SCHEMA " + quoted); err != nil {
		admin.Close()
		t.Fatal(err)
	}

	t.Cleanup(func() {
		if _, err := admin.Exec("DROP SCHEMA " + quoted + " CASCADE"); err != nil {
			t.Error(err)
		}
		admin.Close()
	})

	parsed, err := url.Parse(dsn)
	if err != nil || (parsed.Scheme != "postgres" && parsed.Scheme != "postgresql") {
		t.Fatal("TEST_DATABASE_URL must be a postgres URL")
	}
	q := parsed.Query()
	q.Set("search_path", schema)
	parsed.RawQuery = q.Encode()

	db, err := sql.Open("pgx", parsed.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })

	for _, path := range []string{"../../migrations/001_init.sql", "../../migrations/003_order_idempotency.sql"} {
		migration, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = db.Exec(string(migration)); err != nil {
			t.Fatal(err)
		}
	}

	return db, New(db)
}

func request(t *testing.T, h http.Handler, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func addProduct(t *testing.T, db *sql.DB, sku string, stock int) int64 {
	t.Helper()
	var id int64
	if err := db.QueryRow(`INSERT INTO products(sku,name,price,stock) VALUES($1,$1,100,$2) RETURNING id`, sku, stock).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

func TestOrderInsufficientIsAtomic(t *testing.T) {
	db, h := testServer(t)
	addProduct(t, db, "A", 10)
	addProduct(t, db, "B", 1)
	w := request(t, h, "POST", "/api/orders", `{"customer":"Test","items":[{"sku":"A","qty":2},{"sku":"B","qty":2}]}`)
	if w.Code != 409 {
		t.Fatalf("status %d: %s", w.Code, w.Body.String())
	}
	var body struct {
		Error struct {
			Code      string `json:"code"`
			SKU       string `json:"sku"`
			Available int    `json:"available"`
		} `json:"error"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Error.Code != "INSUFFICIENT_STOCK" || body.Error.SKU != "B" || body.Error.Available != 1 {
		t.Fatalf("unexpected error: %+v", body.Error)
	}
	var a, b, orders, movements int
	if err := db.QueryRow(`SELECT (SELECT stock FROM products WHERE sku='A'), (SELECT stock FROM products WHERE sku='B'), (SELECT count(*) FROM sales_orders), (SELECT count(*) FROM stock_movements)`).Scan(&a, &b, &orders, &movements); err != nil {
		t.Fatal(err)
	}
	if a != 10 || b != 1 || orders != 0 || movements != 0 {
		t.Fatalf("stock=%d,%d orders=%d movements=%d", a, b, orders, movements)
	}
}

func TestOrderAndCancellationWriteMovements(t *testing.T) {
	db, h := testServer(t)
	productID := addProduct(t, db, "A", 10)
	w := request(t, h, "POST", "/api/orders", `{"customer":"Test","items":[{"sku":"A","qty":3}]}`)
	if w.Code != 201 {
		t.Fatalf("status %d: %s", w.Code, w.Body.String())
	}
	var o models.Order
	if err := json.Unmarshal(w.Body.Bytes(), &o); err != nil {
		t.Fatal(err)
	}
	if o.Total != 300 || len(o.Items) != 1 || o.Items[0].UnitPrice != 100 {
		t.Fatalf("order: %+v", o)
	}
	var stock, count int
	if err := db.QueryRow(`SELECT stock,(SELECT count(*) FROM stock_movements WHERE product_id=$1 AND type='out' AND qty=3) FROM products WHERE id=$1`, productID).Scan(&stock, &count); err != nil {
		t.Fatal(err)
	}
	if stock != 7 || count != 1 {
		t.Fatalf("stock=%d movement count=%d", stock, count)
	}
	w = request(t, h, "POST", fmt.Sprintf("/api/orders/%d/cancel", o.ID), "")
	if w.Code != 200 {
		t.Fatalf("cancel status %d: %s", w.Code, w.Body.String())
	}
	if err := db.QueryRow(`SELECT stock,(SELECT count(*) FROM stock_movements WHERE product_id=$1 AND type='in' AND qty=3) FROM products WHERE id=$1`, productID).Scan(&stock, &count); err != nil {
		t.Fatal(err)
	}
	if stock != 10 || count != 1 {
		t.Fatalf("stock=%d movement count=%d", stock, count)
	}
	w = request(t, h, "POST", fmt.Sprintf("/api/orders/%d/cancel", o.ID), "")
	if w.Code != 409 {
		t.Fatalf("second cancel status %d", w.Code)
	}
	w = request(t, h, "DELETE", fmt.Sprintf("/api/products/%d", productID), "")
	if w.Code != 409 {
		t.Fatalf("delete history status %d", w.Code)
	}
}

func TestLargeOrderTotalIsDecimalString(t *testing.T) {
	db, h := testServer(t)
	if _, err := db.Exec(`INSERT INTO products(sku,name,price,stock) VALUES('LARGE','Large',2147483647,4194305)`); err != nil {
		t.Fatal(err)
	}
	w := request(t, h, "POST", "/api/orders", `{"customer":"Test","items":[{"sku":"LARGE","qty":4194305}]}`)
	if w.Code != 201 {
		t.Fatalf("status %d: %s", w.Code, w.Body.String())
	}
	var response struct {
		ID    int64           `json:"id"`
		Total json.RawMessage `json:"total"`
	}
	want := fmt.Sprintf("%q", fmt.Sprintf("%d", int64(2147483647)*4194305))
	for _, method := range []string{"create", "get", "cancel"} {
		if method == "get" {
			w = request(t, h, "GET", fmt.Sprintf("/api/orders/%d", response.ID), "")
		} else if method == "cancel" {
			w = request(t, h, "POST", fmt.Sprintf("/api/orders/%d/cancel", response.ID), "")
		}
		if method != "create" && w.Code != 200 {
			t.Fatalf("%s status %d: %s", method, w.Code, w.Body.String())
		}
		if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
			t.Fatal(err)
		}
		if string(response.Total) != want {
			t.Fatalf("%s total = %s, want %s", method, response.Total, want)
		}
	}
}

func TestMovementTimestampUsesTransactionTime(t *testing.T) {
	db, _ := testServer(t)
	id := addProduct(t, db, "A", 1)
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()

	var started time.Time
	if err := tx.QueryRow(`SELECT now()`).Scan(&started); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(`SELECT pg_sleep(0.02)`); err != nil {
		t.Fatal(err)
	}

	var written time.Time
	if err := tx.QueryRow(`INSERT INTO stock_movements(product_id,type,qty) VALUES($1,'in',1) RETURNING created_at`, id).Scan(&written); err != nil {
		t.Fatal(err)
	}
	if !written.Equal(started) {
		t.Fatalf("movement timestamp %v, transaction start %v", written, started)
	}
}

func TestStockAdjustmentIsAtomic(t *testing.T) {
	db, h := testServer(t)
	id := addProduct(t, db, "A", 5)
	path := fmt.Sprintf("/api/products/%d/stock", id)
	w := request(t, h, "POST", path, `{"type":"out","qty":6,"note":"overdraw"}`)
	if w.Code != 409 {
		t.Fatalf("status %d: %s", w.Code, w.Body.String())
	}
	var stock, count int
	if err := db.QueryRow(`SELECT stock,(SELECT count(*) FROM stock_movements WHERE product_id=$1) FROM products WHERE id=$1`, id).Scan(&stock, &count); err != nil {
		t.Fatal(err)
	}
	if stock != 5 || count != 0 {
		t.Fatalf("stock=%d movements=%d", stock, count)
	}
	w = request(t, h, "POST", path, `{"type":"in","qty":3,"note":"delivery"}`)
	if w.Code != 200 {
		t.Fatalf("status %d: %s", w.Code, w.Body.String())
	}
	if err := db.QueryRow(`SELECT stock,(SELECT count(*) FROM stock_movements WHERE product_id=$1 AND type='in' AND qty=3) FROM products WHERE id=$1`, id).Scan(&stock, &count); err != nil {
		t.Fatal(err)
	}
	if stock != 8 || count != 1 {
		t.Fatalf("stock=%d movements=%d", stock, count)
	}
}

func TestConcurrentOrdersCannotOversell(t *testing.T) {
	db, h := testServer(t)
	addProduct(t, db, "A", 1)
	const n = 8
	results := make(chan int, n)
	var wg sync.WaitGroup
	for range n {
		wg.Add(1)
		go func() {
			defer wg.Done()
			w := httptest.NewRecorder()
			r := httptest.NewRequest("POST", "/api/orders", bytes.NewBufferString(`{"customer":"Test","items":[{"sku":"A","qty":1}]}`))
			h.ServeHTTP(w, r)
			results <- w.Code
		}()
	}
	wg.Wait()
	close(results)
	success, conflict := 0, 0
	for status := range results {
		if status == 201 {
			success++
		} else if status == 409 {
			conflict++
		} else {
			t.Errorf("unexpected status %d", status)
		}
	}
	var stock, orders, movements int
	if err := db.QueryRow(`SELECT (SELECT stock FROM products WHERE sku='A'),(SELECT count(*) FROM sales_orders),(SELECT count(*) FROM stock_movements)`).Scan(&stock, &orders, &movements); err != nil {
		t.Fatal(err)
	}
	if success != 1 || conflict != n-1 || stock != 0 || orders != 1 || movements != 1 {
		t.Fatalf("success=%d conflict=%d stock=%d orders=%d movements=%d", success, conflict, stock, orders, movements)
	}
}

func TestProductValidationPointerValues(t *testing.T) {
	zero := int64(0)
	inactive := false
	in := models.ProductInput{SKU: " A ", Name: " Name ", Price: &zero, IsActive: &inactive}
	if msg := in.Validate(true); msg != "" || in.SKU != "A" || in.Name != "Name" {
		t.Fatalf("message=%q sku=%q name=%q", msg, in.SKU, in.Name)
	}
	in.IsActive = nil
	if msg := in.Validate(false); msg != "" {
		t.Fatalf("omitted create is_active: %s", msg)
	}
	if msg := in.Validate(true); msg != "is_active is required" {
		t.Fatalf("omitted update is_active: %q", msg)
	}
	in.Price = nil
	if msg := in.Validate(true); msg != "Price must be an integer between 0 and 2147483647" {
		t.Fatalf("missing price precedence: %q", msg)
	}
}

func TestRequestValidationPrecedence(t *testing.T) {
	h := New(nil)
	tests := []struct {
		method, path, body, message string
	}{
		{"POST", "/api/products", `{"sku":" ","name":"","price":-1}`, "SKU is required"},
		{"POST", "/api/products/1/stock", `{"type":"in","qty":2147483648}`, "type must be in or out and qty must be a positive integer"},
		{"POST", "/api/orders", `{"customer":" ","items":[{"sku":"","qty":0}]}`, "Customer and at least one item are required"},
		{"POST", "/api/orders", `{"customer":"C","items":[]}`, "Customer and at least one item are required"},
		{"POST", "/api/orders", `{"customer":"C","items":[{"sku":" A ","qty":1},{"sku":"A","qty":0}]}`, "Each item requires a SKU and positive integer quantity"},
		{"POST", "/api/orders", `{"customer":"C","items":[{"sku":" A ","qty":1},{"sku":"A","qty":1},{"sku":"","qty":0}]}`, "Duplicate SKU: A"},
	}
	for _, tt := range tests {
		t.Run(tt.message, func(t *testing.T) {
			w := request(t, h, tt.method, tt.path, tt.body)
			var body struct {
				Error apiError `json:"error"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if w.Code != http.StatusBadRequest || body.Error.Code != "VALIDATION_ERROR" || body.Error.Message != tt.message {
				t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
			}
		})
	}
}
