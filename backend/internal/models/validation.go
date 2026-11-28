package models

import (
	"strings"

	"github.com/go-playground/validator/v10"
)

var validate = validator.New(validator.WithRequiredStructEnabled())

func (in *ProductInput) Validate(requireActive bool) string {
	in.SKU = strings.TrimSpace(in.SKU)
	in.Name = strings.TrimSpace(in.Name)

	if err := validate.Struct(in); err != nil {
		switch err.(validator.ValidationErrors)[0].Field() {
		case "SKU":
			return "SKU is required"
		case "Name":
			return "Name is required"
		case "Price":
			return "Price must be an integer between 0 and 2147483647"
		}
	}

	if requireActive && validate.Struct(struct {
		IsActive *bool `validate:"required"`
	}{in.IsActive}) != nil {
		return "is_active is required"
	}

	return ""
}

func (in *StockInput) Validate() string {
	if validate.Struct(in) != nil {
		return "type must be in or out and qty must be a positive integer"
	}

	return ""
}

func (in *OrderRequest) Validate() string {
	in.Customer = strings.TrimSpace(in.Customer)
	if validate.Struct(in) != nil {
		return "Customer and at least one item are required"
	}

	seen := make(map[string]bool, len(in.Items))
	for i := range in.Items {
		item := &in.Items[i]
		item.SKU = strings.TrimSpace(item.SKU)
		if validate.Struct(item) != nil {
			return "Each item requires a SKU and positive integer quantity"
		}

		if seen[item.SKU] {
			return "Duplicate SKU: " + item.SKU
		}
		seen[item.SKU] = true
	}

	return ""
}
