USE
order_delivery;

INSERT INTO orders (user_id, status, total_amount, payment_method, payment_status,
                    address_street, address_city, address_state, address_zip, address_country)
VALUES ('1001', 'pending', 49.99, 'card', 'paid', '123 Main St', 'Springfield', 'IL', '62701', 'US'),
       ('1002', 'confirmed', 15.50, 'cash', 'pending', '456 Oak Ave', 'Springfield', 'IL', '62702', 'US'),
       ('1003', 'delivered', 89.00, 'card', 'paid', '789 Pine Rd', 'Springfield', 'IL', '62703', 'US');

INSERT INTO order_items (order_id, product_id, product_name, quantity, unit_price, subtotal)
VALUES (1, '5001', 'Margherita Pizza', 2, 19.99, 39.98),
       (1, '5002', 'Garlic Bread', 1, 10.01, 10.01),
       (2, '5003', 'Caesar Salad', 1, 15.50, 15.50),
       (3, '5004', 'Family Combo', 1, 89.00, 89.00);

INSERT INTO deliveries (order_id, delivery_partner, tracking_number, status, assigned_at)
VALUES (1, 'partner_a', 'TRK-1001', 'assigned', NOW()),
       (2, 'partner_b', 'TRK-1002', 'picked_up', NOW()),
       (3, 'partner_a', 'TRK-1003', 'delivered', NOW());

INSERT INTO drivers (name, phone, status)
VALUES ('John Doe', '+15550001', 'available'),
       ('Jane Smith', '+15550002', 'busy');