package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"sort"

	"stockflow/backend/internal/models"
)

type lockedProduct struct{ id, price, stock int64 }

func (s *server) createOrder(w http.ResponseWriter, r *http.Request) {
	var in models.OrderRequest
	if !decode(w, r, &in) {
		return
	}
	if msg := in.Validate(); msg != "" {
		failure(w, 400, "VALIDATION_ERROR", msg)
		return
	}

	sort.Slice(in.Items, func(i, j int) bool { return in.Items[i].SKU < in.Items[j].SKU })
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		internal(w, err)
		return
	}
	defer tx.Rollback()

	key := r.Header.Get("Idempotency-Key")
	if key != "" {
		payload, err := json.Marshal(in)
		if err != nil {
			internal(w, err)
			return
		}
		var inserted string
		err = tx.QueryRowContext(r.Context(), `INSERT INTO order_idempotency(key, request_payload) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING key`, key, string(payload)).Scan(&inserted)
		if errors.Is(err, sql.ErrNoRows) {
			var storedPayload, response string
			err = tx.QueryRowContext(r.Context(), `SELECT request_payload, response_payload FROM order_idempotency WHERE key=$1`, key).Scan(&storedPayload, &response)
			if err != nil {
				internal(w, err)
				return
			}
			if storedPayload != string(payload) {
				failure(w, 409, "IDEMPOTENCY_KEY_REUSED", "Idempotency key was used with a different order")
				return
			}
			jsonResponse(w, 201, json.RawMessage(response))
			return
		}
		if err != nil {
			internal(w, err)
			return
		}
	}

	products := make([]lockedProduct, len(in.Items))
	var total int64
	for i, item := range in.Items {
		p := &products[i]
		err = tx.QueryRowContext(r.Context(), `SELECT id,price,stock FROM products WHERE sku=$1 FOR UPDATE`, item.SKU).Scan(&p.id, &p.price, &p.stock)
		if errors.Is(err, sql.ErrNoRows) {
			failure(w, 400, "VALIDATION_ERROR", "Unknown SKU: "+item.SKU)
			return
		}
		if err != nil {
			internal(w, err)
			return
		}
	}

	for i, item := range in.Items {
		p := products[i]
		if p.stock < item.Qty {
			insufficient(w, item.SKU, p.stock)
			return
		}
		if p.price != 0 && item.Qty > (math.MaxInt64-total)/p.price {
			failure(w, 400, "VALIDATION_ERROR", "Order total is too large")
			return
		}
		total += p.price * item.Qty
	}

	var id int64
	err = tx.QueryRowContext(r.Context(), `INSERT INTO sales_orders(customer,total) VALUES($1,$2) RETURNING id`, in.Customer, total).Scan(&id)
	if err != nil {
		internal(w, err)
		return
	}

	for i, item := range in.Items {
		p := products[i]
		_, err = tx.ExecContext(r.Context(), `INSERT INTO sales_order_items(order_id,sku,qty,unit_price) VALUES($1,$2,$3,$4)`, id, item.SKU, item.Qty, p.price)
		if err != nil {
			internal(w, err)
			return
		}

		_, err = tx.ExecContext(r.Context(), `UPDATE products SET stock=stock-$1 WHERE id=$2`, item.Qty, p.id)
		if err != nil {
			internal(w, err)
			return
		}

		_, err = tx.ExecContext(r.Context(), `INSERT INTO stock_movements(product_id,type,qty,note) VALUES($1,'out',$2,$3)`, p.id, item.Qty, fmt.Sprintf("Sale order #%d", id))
		if err != nil {
			internal(w, err)
			return
		}
	}

	result, err := loadOrder(r.Context(), tx, id)
	if err != nil {
		internal(w, err)
		return
	}
	if key != "" {
		response, err := json.Marshal(result)
		if err != nil {
			internal(w, err)
			return
		}
		if _, err = tx.ExecContext(r.Context(), `UPDATE order_idempotency SET response_payload=$2 WHERE key=$1`, key, string(response)); err != nil {
			internal(w, err)
			return
		}
	}
	if err = tx.Commit(); err != nil {
		internal(w, err)
		return
	}

	jsonResponse(w, 201, result)
}

type queryer interface {
	QueryRowContext(context.Context, string, ...interface{}) *sql.Row
	QueryContext(context.Context, string, ...interface{}) (*sql.Rows, error)
}

func loadOrder(ctx context.Context, q queryer, id int64) (models.Order, error) {
	var o models.Order
	err := q.QueryRowContext(ctx, `SELECT id,customer,status,total,created_at,cancelled_at FROM sales_orders WHERE id=$1`, id).Scan(&o.ID, &o.Customer, &o.Status, &o.Total, &o.CreatedAt, &o.CancelledAt)
	if err != nil {
		return o, err
	}

	rows, err := q.QueryContext(ctx, `SELECT sku,qty,unit_price FROM sales_order_items WHERE order_id=$1 ORDER BY id`, id)
	if err != nil {
		return o, err
	}
	defer rows.Close()

	o.Items = make([]models.OrderItem, 0)
	for rows.Next() {
		var item models.OrderItem
		if err = rows.Scan(&item.SKU, &item.Qty, &item.UnitPrice); err != nil {
			return o, err
		}
		o.Items = append(o.Items, item)
	}

	return o, rows.Err()
}

func (s *server) getOrder(w http.ResponseWriter, r *http.Request) {
	id, ok := idParam(w, r)
	if !ok {
		return
	}

	o, err := loadOrder(r.Context(), s.db, id)
	if errors.Is(err, sql.ErrNoRows) {
		notFound(w, "Order")
		return
	}
	if err != nil {
		internal(w, err)
		return
	}

	jsonResponse(w, 200, o)
}

func (s *server) cancelOrder(w http.ResponseWriter, r *http.Request) {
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

	var status string
	err = tx.QueryRowContext(r.Context(), `SELECT status FROM sales_orders WHERE id=$1 FOR UPDATE`, id).Scan(&status)
	if errors.Is(err, sql.ErrNoRows) {
		notFound(w, "Order")
		return
	}
	if err != nil {
		internal(w, err)
		return
	}

	if status == "CANCELLED" {
		failure(w, 409, "ORDER_ALREADY_CANCELLED", "Order is already cancelled")
		return
	}

	o, err := loadOrder(r.Context(), tx, id)
	if err != nil {
		internal(w, err)
		return
	}

	sort.Slice(o.Items, func(i, j int) bool { return o.Items[i].SKU < o.Items[j].SKU })
	products := make([]lockedProduct, len(o.Items))
	for i, item := range o.Items {
		p := &products[i]
		err = tx.QueryRowContext(r.Context(), `SELECT id,stock FROM products WHERE sku=$1 FOR UPDATE`, item.SKU).Scan(&p.id, &p.stock)
		if err != nil {
			internal(w, err)
			return
		}
		if p.stock+item.Qty > math.MaxInt32 {
			failure(w, 409, "STOCK_LIMIT_EXCEEDED", "Cancelling would exceed the stock limit for "+item.SKU)
			return
		}
	}

	for i, item := range o.Items {
		_, err = tx.ExecContext(r.Context(), `UPDATE products SET stock=stock+$1 WHERE id=$2`, item.Qty, products[i].id)
		if err != nil {
			internal(w, err)
			return
		}

		_, err = tx.ExecContext(r.Context(), `INSERT INTO stock_movements(product_id,type,qty,note) VALUES($1,'in',$2,$3)`, products[i].id, item.Qty, fmt.Sprintf("Cancellation of order #%d", id))
		if err != nil {
			internal(w, err)
			return
		}
	}

	_, err = tx.ExecContext(r.Context(), `UPDATE sales_orders SET status='CANCELLED', cancelled_at=now() WHERE id=$1`, id)
	if err != nil {
		internal(w, err)
		return
	}

	o, err = loadOrder(r.Context(), tx, id)
	if err != nil {
		internal(w, err)
		return
	}
	if err = tx.Commit(); err != nil {
		internal(w, err)
		return
	}

	jsonResponse(w, 200, o)
}
