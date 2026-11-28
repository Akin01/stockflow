INSERT INTO products (sku, name, price, stock, is_active) VALUES
('RICE-5KG', 'Premium Rice 5 kg', 78000, 48, true),
('OIL-1L', 'Cooking Oil 1 L', 21000, 35, true),
('SUGAR-1KG', 'Granulated Sugar 1 kg', 18000, 8, true),
('FLOUR-1KG', 'All Purpose Flour 1 kg', 14500, 24, true),
('COFFEE-200G', 'Ground Coffee 200 g', 42000, 16, true),
('TEA-25', 'Black Tea 25 Bags', 16500, 30, true),
('MILK-1L', 'UHT Milk 1 L', 19500, 7, true),
('SALT-500G', 'Fine Salt 500 g', 7000, 50, true),
('NOODLE-5', 'Instant Noodles 5 Pack', 16000, 60, true),
('SOAP-400ML', 'Dish Soap 400 ml', 15000, 19, true),
('TISSUE-250', 'Facial Tissue 250 Sheets', 22500, 10, true),
('WATER-1L', 'Mineral Water 1 L', 6500, 0, false);

INSERT INTO sales_orders (customer, total) VALUES ('Warung Melati', 99000), ('Toko Sinar', 52500);
INSERT INTO sales_order_items (order_id, sku, qty, unit_price) VALUES
(1, 'RICE-5KG', 1, 78000), (1, 'OIL-1L', 1, 21000),
(2, 'TEA-25', 1, 16500), (2, 'SUGAR-1KG', 2, 18000);
INSERT INTO stock_movements (product_id, type, qty, note)
SELECT id, 'out', 1, 'Sale order #1' FROM products WHERE sku IN ('RICE-5KG', 'OIL-1L');
INSERT INTO stock_movements (product_id, type, qty, note)
SELECT id, 'out', CASE WHEN sku = 'SUGAR-1KG' THEN 2 ELSE 1 END, 'Sale order #2' FROM products WHERE sku IN ('TEA-25', 'SUGAR-1KG');
