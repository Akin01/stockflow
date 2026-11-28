package api

import (
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log"
	"math"
	"net/http"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5/pgconn"

	"stockflow/backend/internal/models"
)

type server struct{ db *sql.DB }

type apiError struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	SKU       string `json:"sku,omitempty"`
	Available *int64 `json:"available,omitempty"`
}

func New(db *sql.DB) http.Handler {
	s := &server{db: db}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/products", s.listProducts)
	mux.HandleFunc("POST /api/products", s.createProduct)
	mux.HandleFunc("PUT /api/products/{id}", s.updateProduct)
	mux.HandleFunc("DELETE /api/products/{id}", s.deleteProduct)
	mux.HandleFunc("POST /api/products/{id}/stock", s.adjustStock)
	mux.HandleFunc("GET /api/products/{id}/movements", s.movements)
	mux.HandleFunc("POST /api/orders", s.createOrder)
	mux.HandleFunc("GET /api/orders/{id}", s.getOrder)
	mux.HandleFunc("GET /api/reports/daily-sales", s.dailySales)
	mux.HandleFunc("POST /api/orders/{id}/cancel", s.cancelOrder)

	return mux
}

func jsonResponse(w http.ResponseWriter, status int, v interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(v); err != nil {
		log.Printf("encode response: %v", err)
	}
}

func failure(w http.ResponseWriter, status int, code, message string) {
	jsonResponse(w, status, map[string]interface{}{"error": apiError{Code: code, Message: message}})
}

func insufficient(w http.ResponseWriter, sku string, available int64) {
	jsonResponse(w, http.StatusConflict, map[string]interface{}{"error": apiError{Code: "INSUFFICIENT_STOCK", Message: "Insufficient stock", SKU: sku, Available: &available}})
}

func internal(w http.ResponseWriter, err error) {
	log.Printf("request failed: %v", err)
	failure(w, http.StatusInternalServerError, "INTERNAL_ERROR", "An internal error occurred")
}

func decode(w http.ResponseWriter, r *http.Request, dst interface{}) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()

	if err := dec.Decode(dst); err != nil {
		failure(w, 400, "VALIDATION_ERROR", "Invalid JSON body: "+err.Error())
		return false
	}

	if err := dec.Decode(&struct{}{}); err != io.EOF {
		failure(w, 400, "VALIDATION_ERROR", "Body must contain one JSON object")
		return false
	}

	return true
}

func idParam(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 32)
	if err != nil || id <= 0 {
		failure(w, 400, "VALIDATION_ERROR", "Invalid id")
		return 0, false
	}

	return id, true
}

func notFound(w http.ResponseWriter, what string) { failure(w, 404, "NOT_FOUND", what+" not found") }

func dbError(w http.ResponseWriter, err error) {
	var pg *pgconn.PgError
	if errors.As(err, &pg) && pg.Code == "23505" {
		failure(w, 409, "DUPLICATE_SKU", "SKU already exists")
		return
	}

	internal(w, err)
}

const productColumns = `p.id, p.sku, p.name, p.price, p.stock, p.is_active, p.created_at, (SELECT max(m.created_at) FROM stock_movements m WHERE m.product_id = p.id)`

type scanner interface{ Scan(...interface{}) error }

func scanProduct(row scanner) (models.Product, error) {
	var p models.Product
	err := row.Scan(&p.ID, &p.SKU, &p.Name, &p.Price, &p.Stock, &p.IsActive, &p.CreatedAt, &p.LastMovementAt)
	return p, err
}

func (s *server) listProducts(w http.ResponseWriter, r *http.Request) {
	page, limit := int64(1), int64(20)
	var err error
	if v := r.URL.Query().Get("page"); v != "" {
		page, err = strconv.ParseInt(v, 10, 32)
		if err != nil || page < 1 {
			failure(w, 400, "VALIDATION_ERROR", "page must be a positive integer")
			return
		}
	}

	if v := r.URL.Query().Get("limit"); v != "" {
		limit, err = strconv.ParseInt(v, 10, 32)
		if err != nil || limit < 1 || limit > 100 {
			failure(w, 400, "VALIDATION_ERROR", "limit must be between 1 and 100")
			return
		}
	}

	search := strings.TrimSpace(r.URL.Query().Get("search"))
	var total int64
	if err = s.db.QueryRowContext(r.Context(), `SELECT count(*) FROM products WHERE strpos(lower(sku), lower($1)) > 0 OR strpos(lower(name), lower($1)) > 0 OR $1 = ''`, search).Scan(&total); err != nil {
		internal(w, err)
		return
	}

	rows, err := s.db.QueryContext(r.Context(), `SELECT `+productColumns+` FROM products p WHERE strpos(lower(p.sku), lower($1)) > 0 OR strpos(lower(p.name), lower($1)) > 0 OR $1 = '' ORDER BY p.id LIMIT $2 OFFSET $3`, search, limit, (page-1)*limit)
	if err != nil {
		internal(w, err)
		return
	}
	defer rows.Close()

	data := make([]models.Product, 0)
	for rows.Next() {
		p, e := scanProduct(rows)
		if e != nil {
			internal(w, e)
			return
		}
		data = append(data, p)
	}

	if err = rows.Err(); err != nil {
		internal(w, err)
		return
	}

	jsonResponse(w, 200, map[string]interface{}{"data": data, "page": page, "limit": limit, "total": total})
}

func (s *server) createProduct(w http.ResponseWriter, r *http.Request) {
	var in models.ProductInput
	if !decode(w, r, &in) {
		return
	}
	if msg := in.Validate(false); msg != "" {
		failure(w, 400, "VALIDATION_ERROR", msg)
		return
	}

	active := true
	if in.IsActive != nil {
		active = *in.IsActive
	}

	var id int64
	err := s.db.QueryRowContext(r.Context(), `INSERT INTO products(sku,name,price,is_active) VALUES($1,$2,$3,$4) RETURNING id`, in.SKU, in.Name, *in.Price, active).Scan(&id)
	if err != nil {
		dbError(w, err)
		return
	}

	p, err := scanProduct(s.db.QueryRowContext(r.Context(), `SELECT `+productColumns+` FROM products p WHERE p.id=$1`, id))
	if err != nil {
		internal(w, err)
		return
	}

	jsonResponse(w, 201, p)
}

func (s *server) updateProduct(w http.ResponseWriter, r *http.Request) {
	id, ok := idParam(w, r)
	if !ok {
		return
	}

	var in models.ProductInput
	if !decode(w, r, &in) {
		return
	}
	if msg := in.Validate(true); msg != "" {
		failure(w, 400, "VALIDATION_ERROR", msg)
		return
	}

	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		internal(w, err)
		return
	}
	defer tx.Rollback()

	var oldSKU string
	err = tx.QueryRowContext(r.Context(), `SELECT sku FROM products WHERE id=$1 FOR UPDATE`, id).Scan(&oldSKU)
	if errors.Is(err, sql.ErrNoRows) {
		notFound(w, "Product")
		return
	}
	if err != nil {
		internal(w, err)
		return
	}

	if oldSKU != in.SKU {
		var history bool
		err = tx.QueryRowContext(r.Context(), `SELECT EXISTS(SELECT 1 FROM stock_movements WHERE product_id=$1) OR EXISTS(SELECT 1 FROM sales_order_items WHERE sku=$2)`, id, oldSKU).Scan(&history)
		if err != nil {
			internal(w, err)
			return
		}
		if history {
			failure(w, 409, "PRODUCT_HAS_HISTORY", "SKU cannot be changed after stock or order history exists")
			return
		}
	}

	_, err = tx.ExecContext(r.Context(), `UPDATE products SET sku=$1,name=$2,price=$3,is_active=$4 WHERE id=$5`, in.SKU, in.Name, *in.Price, *in.IsActive, id)
	if err != nil {
		dbError(w, err)
		return
	}

	p, err := scanProduct(tx.QueryRowContext(r.Context(), `SELECT `+productColumns+` FROM products p WHERE p.id=$1`, id))
	if err != nil {
		internal(w, err)
		return
	}
	if err = tx.Commit(); err != nil {
		internal(w, err)
		return
	}

	jsonResponse(w, 200, p)
}

func (s *server) deleteProduct(w http.ResponseWriter, r *http.Request) {
	id, ok := idParam(w, r)
	if !ok {
		return
	}

	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		internal(w, err)
		return
	}
	defer tx.Rollback()

	var sku string
	err = tx.QueryRowContext(r.Context(), `SELECT sku FROM products WHERE id=$1 FOR UPDATE`, id).Scan(&sku)
	if errors.Is(err, sql.ErrNoRows) {
		notFound(w, "Product")
		return
	}
	if err != nil {
		internal(w, err)
		return
	}

	var history bool
	err = tx.QueryRowContext(r.Context(), `SELECT EXISTS(SELECT 1 FROM stock_movements WHERE product_id=$1) OR EXISTS(SELECT 1 FROM sales_order_items WHERE sku=$2)`, id, sku).Scan(&history)
	if err != nil {
		internal(w, err)
		return
	}
	if history {
		failure(w, 409, "PRODUCT_HAS_HISTORY", "Product has history and cannot be deleted")
		return
	}

	if _, err = tx.ExecContext(r.Context(), `DELETE FROM products WHERE id=$1`, id); err != nil {
		internal(w, err)
		return
	}
	if err = tx.Commit(); err != nil {
		internal(w, err)
		return
	}

	w.WriteHeader(204)
}

func (s *server) adjustStock(w http.ResponseWriter, r *http.Request) {
	id, ok := idParam(w, r)
	if !ok {
		return
	}

	var in models.StockInput
	if !decode(w, r, &in) {
		return
	}
	if msg := in.Validate(); msg != "" {
		failure(w, 400, "VALIDATION_ERROR", msg)
		return
	}

	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		internal(w, err)
		return
	}
	defer tx.Rollback()

	var stock int64
	err = tx.QueryRowContext(r.Context(), `SELECT stock FROM products WHERE id=$1 FOR UPDATE`, id).Scan(&stock)
	if errors.Is(err, sql.ErrNoRows) {
		notFound(w, "Product")
		return
	}
	if err != nil {
		internal(w, err)
		return
	}
	if in.Type == "out" && in.Qty > stock {
		insufficient(w, "", stock)
		return
	}

	delta := in.Qty
	if in.Type == "out" {
		delta = -delta
	}
	if stock+delta > math.MaxInt32 {
		failure(w, 400, "VALIDATION_ERROR", "Resulting stock is too large")
		return
	}

	_, err = tx.ExecContext(r.Context(), `UPDATE products SET stock=stock+$1 WHERE id=$2`, delta, id)
	if err != nil {
		internal(w, err)
		return
	}

	_, err = tx.ExecContext(r.Context(), `INSERT INTO stock_movements(product_id,type,qty,note) VALUES($1,$2,$3,$4)`, id, in.Type, in.Qty, in.Note)
	if err != nil {
		internal(w, err)
		return
	}

	p, err := scanProduct(tx.QueryRowContext(r.Context(), `SELECT `+productColumns+` FROM products p WHERE p.id=$1`, id))
	if err != nil {
		internal(w, err)
		return
	}
	if err = tx.Commit(); err != nil {
		internal(w, err)
		return
	}

	jsonResponse(w, 200, p)
}

func (s *server) movements(w http.ResponseWriter, r *http.Request) {
	id, ok := idParam(w, r)
	if !ok {
		return
	}

	var exists bool
	if err := s.db.QueryRowContext(r.Context(), `SELECT EXISTS(SELECT 1 FROM products WHERE id=$1)`, id).Scan(&exists); err != nil {
		internal(w, err)
		return
	}
	if !exists {
		notFound(w, "Product")
		return
	}

	rows, err := s.db.QueryContext(r.Context(), `SELECT id,product_id,type,qty,note,created_at FROM stock_movements WHERE product_id=$1 ORDER BY created_at DESC,id DESC`, id)
	if err != nil {
		internal(w, err)
		return
	}
	defer rows.Close()

	data := make([]models.Movement, 0)
	for rows.Next() {
		var m models.Movement
		if err = rows.Scan(&m.ID, &m.ProductID, &m.Type, &m.Qty, &m.Note, &m.CreatedAt); err != nil {
			internal(w, err)
			return
		}
		data = append(data, m)
	}

	if err = rows.Err(); err != nil {
		internal(w, err)
		return
	}

	jsonResponse(w, 200, map[string]interface{}{"data": data})
}
