-- 0008 — Dữ liệu khởi tạo: vai trò, ma trận quyền, tổ chức, kho, đơn vị, bộ phận
-- Ma trận quyền là ĐỀ XUẤT: admin chỉnh lại trong màn hình Quản trị → Vai trò & phân quyền.

-- ---------- Vai trò ----------
insert into roles(id, name, base_role, active, sort) values
  ('base','Cơ bản',null,true,0)
on conflict (id) do update set name = excluded.name;
insert into roles(id, name, base_role, active, sort) values
  ('admin','Quản trị',null,true,100),
  ('sales','Kinh doanh','base',true,90),
  ('purchasing','Mua hàng','base',true,80),
  ('accountant','Kế toán','base',true,70),
  ('engineer','Kỹ thuật','base',true,60),
  ('warehouse','Thủ kho','base',true,50),
  ('qc','QC','base',true,40),
  ('driver','Lái xe','base',true,10)
on conflict (id) do update set name = excluded.name, base_role = excluded.base_role, sort = excluded.sort;

-- ---------- Ma trận quyền ----------
-- Danh sách module: dashboard, my_work, chat, comms, sales, pr, purchasing, production, cutting, welding,
--   warehouse, stocktake, stock, trace, warehouse_settings, catalog, hr, bi, rewards, audit, admin
do $$
declare g record; a text;
begin
  for g in select * from (values
    -- role, module, actions (V=view C=create E=edit D=delete A=approve X=export S=view_sensitive)
    ('base','dashboard','V'), ('base','my_work','VCE'), ('base','chat','VC'), ('base','comms','V'),
    ('base','pr','VC'),                                 -- ai cũng tạo được PR của mình
    ('base','stock','V'),

    ('sales','sales','VCEDAX'), ('sales','catalog','VCES'), ('sales','production','V'),
    ('sales','bi','V'),

    ('purchasing','pr','VCEX'), ('purchasing','purchasing','VCEDX'), ('purchasing','catalog','VCES'),
    ('purchasing','warehouse','VC'), ('purchasing','trace','V'), ('purchasing','sales','V'), ('purchasing','bi','V'),

    ('accountant','sales','VX'), ('accountant','pr','VAX'), ('accountant','purchasing','VAX'),
    ('accountant','warehouse','VX'), ('accountant','stocktake','V'), ('accountant','trace','V'),
    ('accountant','catalog','VS'), ('accountant','hr','V'), ('accountant','bi','VCEX'), ('accountant','rewards','V'),

    ('engineer','production','VCEDAX'), ('engineer','cutting','VCED'), ('engineer','welding','VCE'),
    ('engineer','catalog','VCE'), ('engineer','warehouse','VC'), ('engineer','trace','V'), ('engineer','bi','V'),

    ('warehouse','warehouse','VCEDAX'), ('warehouse','stocktake','VCEDA'), ('warehouse','trace','V'),
    ('warehouse','warehouse_settings','VCE'), ('warehouse','catalog','V'), ('warehouse','purchasing','V'),
    ('warehouse','cutting','V'), ('warehouse','bi','V'),

    ('qc','welding','VCEDA'), ('qc','production','V'), ('qc','warehouse','V'), ('qc','trace','V'),
    ('qc','catalog','V'), ('qc','bi','V'),

    ('driver','warehouse','V')
  ) as t(role_id, module, acts) loop
    foreach a in array regexp_split_to_array(g.acts, '') loop
      insert into role_permissions(role_id, module, action, allowed)
      values (g.role_id, g.module,
              case a when 'V' then 'view' when 'C' then 'create' when 'E' then 'edit' when 'D' then 'delete'
                     when 'A' then 'approve' when 'X' then 'export' when 'S' then 'view_sensitive' end,
              true)
      on conflict (role_id, module, action) do update set allowed = true;
    end loop;
  end loop;
end $$;
-- admin: has_perm() luôn trả true, không cần dòng quyền.

-- ---------- Tổ chức (theo cấu hình quan sát được: Nhà máy Nguyên Khê → Kỹ thuật NMNK → Kho NK) ----------
insert into factories(code, name, address) values ('1234','Nhà máy Nguyên Khê','23 Nguyên Khê, Hà Nội')
on conflict (code) do nothing;

insert into departments(factory_id, code, name)
select f.id, d.code, d.name from factories f,
  (values ('NMNK','Kỹ thuật'),('KHO','Kho'),('KD','Kinh doanh'),('MH','Mua hàng'),
          ('KT','Kế toán'),('LX','Lái xe'),('QLC','Quản lý chung'),('QC','QC')) as d(code,name)
where f.code = '1234'
on conflict (code) do nothing;

insert into warehouses(department_id, code, name, address)
select id, 'KHO NK', 'Nguyên Khê Kho', '23 Nguyên Khê, Hà Nội' from departments where code = 'NMNK'
on conflict (code) do nothing;

insert into units(code, name) values
  ('cái','Cái'),('kg','Kilogam'),('m','Mét'),('tấm','Tấm'),('bộ','Bộ'),('cây','Cây'),('lít','Lít'),('hộp','Hộp')
on conflict (code) do nothing;

insert into material_categories(name, sort)
select v.name, v.sort from (values ('Thép tấm',1),('Thép hình',2),('Vật tư hàn',3),('Sơn & hoá chất',4),
  ('Bu lông & phụ kiện',5),('Van an toàn',6),('Khác',99)) as v(name, sort)
where not exists (select 1 from material_categories c where c.name = v.name and c.parent_id is null);

insert into progress_templates(name, note)
select 'Kết cấu thép tiêu chuẩn','Mẫu tiến độ mặc định'
where not exists (select 1 from progress_templates where name = 'Kết cấu thép tiêu chuẩn');
insert into progress_template_steps(template_id, seq, name, weight)
select t.id, s.seq, s.name, s.w from progress_templates t,
  (values (1,'Thiết kế / bóc tách',1),(2,'Chuẩn bị vật tư',1),(3,'Cắt',2),(4,'Hàn',3),
          (5,'Kiểm tra QC',1),(6,'Sơn',1),(7,'Đóng gói & giao',1)) as s(seq,name,w)
where t.id = (select min(id::text)::uuid from progress_templates where name = 'Kết cấu thép tiêu chuẩn')
  and not exists (select 1 from progress_template_steps x where x.template_id = t.id);

insert into settings(key, value) values
  ('branding', '{"name":"ALDA","tagline":"Quản lý vận hành sản xuất"}')
on conflict (key) do nothing;

insert into bi_dashboards(name, description)
select 'Điều hành','Doanh số, mua hàng, tồn kho, tiến độ dự án trên một màn hình'
where not exists (select 1 from bi_dashboards where name = 'Điều hành');
