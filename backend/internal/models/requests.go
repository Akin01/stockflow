package models

type ProductInput struct {
	SKU      string `json:"sku" validate:"required"`
	Name     string `json:"name" validate:"required"`
	Price    *int64 `json:"price" validate:"required,gte=0,lte=2147483647"`
	IsActive *bool  `json:"is_active"`
}

type StockInput struct {
	Type string `json:"type" validate:"required,oneof=in out"`
	Qty  int64  `json:"qty" validate:"gte=1,lte=2147483647"`
	Note string `json:"note"`
}

type OrderRequestItem struct {
	SKU string `json:"sku" validate:"required"`
	Qty int64  `json:"qty" validate:"gte=1,lte=2147483647"`
}

type OrderRequest struct {
	Customer string             `json:"customer" validate:"required"`
	Items    []OrderRequestItem `json:"items" validate:"required,min=1"`
}
