INSERT IGNORE INTO permissions(id,code,description) VALUES
 ('hero.view','hero.view','Xem Hero Slider'),
 ('hero.create','hero.create','Tạo Hero Slider'),
 ('hero.update','hero.update','Sửa nội dung Hero Slider'),
 ('hero.design','hero.design','Thiết kế Hero Slider'),
 ('hero.publish','hero.publish','Xuất bản Hero Slider'),
 ('hero.delete','hero.delete','Xóa Hero Slider');
INSERT IGNORE INTO role_permissions(role_id,permission_id)
 SELECT rp.role_id,p.id FROM role_permissions rp
 JOIN permissions legacy ON legacy.id=rp.permission_id
 JOIN roles r ON r.id=rp.role_id AND r.full_access=0
 JOIN permissions p ON
  (legacy.code='homepage.view' AND p.code='hero.view') OR
  (legacy.code='homepage.create' AND p.code='hero.create') OR
  (legacy.code='homepage.update' AND p.code IN ('hero.update','hero.design','hero.publish')) OR
  (legacy.code='homepage.delete' AND p.code='hero.delete');
