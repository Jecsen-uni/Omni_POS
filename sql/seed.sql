INSERT INTO products (sku, name, price_cents, stock)
VALUES
    ('DR-001', 'Cold Brew', 450, 14),
    ('DR-002', 'Sparkling Water', 225, 20),
    ('FD-001', 'Butter Croissant', 375, 8),
    ('FD-002', 'Chocolate Cookie', 300, 12),
    ('FD-003', 'Banana Bread', 425, 6),
    ('FD-004', 'Blueberry Muffin', 400, 1)
ON CONFLICT (sku) DO NOTHING;
