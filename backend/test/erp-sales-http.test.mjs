import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createErpFixture } from "./helpers/erp.mjs";

const path = "/api/erp/sales-orders";
const post = (client, endpoint, body, status = 200) => client(path + endpoint, { body, status });
const cmd = (action, extra = {}) => ({
  key: randomUUID(),
  reason: "Khách đặt hàng",
  action,
  ...extra,
});
async function setup(t, manifestId) {
  const f = await createErpFixture(t);
  if (manifestId) f.ids.customer = manifestId;
  await f.seed("masters");
  const { admin, user, anonymous } = await f.http();
  const customerId = f.ids.customer;
  const [{ id: itemId }] = (await admin(path + "/items")).rows;
  const [quote] = (await post(admin, "/quotes", { customerId, itemIds: [itemId] })).rows;
  const line = { itemId, qty: "1", quote: quote.token };
  const form = {
    customerId,
    customerRevision: 1,
    day: "2026-12-20",
    address: "Hà Nội",
    notes: "Gửi sáng",
    vat: true,
    lines: [line],
  };
  const write = (body, status) => post(admin, "", body, status);
  return { f, admin, user, anonymous, customerId, itemId, line, form, write };
}

test("X rejects manual and retained prices, then resets", async (t) => {
  const { f, admin, user, form, itemId, customerId, write } = await setup(t);
  const cell = { itemId, customerId, price: "X", defaultRevision: 1, generation: 0 };
  const prices = "/api/erp/prices";
  const save = (patch = {}, status = 200) =>
    admin(prices, { body: { key: randomUUID(), reason: "Thỏa thuận", ...cell, ...patch }, status });
  await save({ customerId: null }, 400);
  const draft = await write(cmd("create", { form }));
  const original = await admin(path + "/" + draft.id);
  await save();
  const retained = { source: original.lines[0].id, itemId, qty: "2" };
  await write(
    cmd("edit", {
      id: draft.id,
      revision: draft.revision,
      keepPrices: true,
      form: { ...form, lines: [retained] },
    }),
    409,
  );
  await write(cmd("confirm", { id: draft.id, revision: draft.revision, keepPrices: true }), 409);
  const quote = async () =>
    (await post(admin, "/quotes", { customerId, itemIds: [itemId] })).rows[0];
  const manual = await quote();
  assert.equal(manual.source, "manual");
  assert.equal(manual.price, null);
  assert.equal(manual.token, undefined);
  await write(cmd("create", { form, keepPrices: true }), 409);
  const create = cmd("create", {
    form: { ...form, lines: [{ itemId, qty: "1", price: "7.1256" }] },
  });
  for (const code of ["sales.view", "sales.create"])
    await f.pool.execute("INSERT INTO role_permissions VALUES('system-user',?)", [code]);
  await post(user, "", create, 403);
  assert.equal((await write(create, 409)).error.code, "ITEM_NOT_FOR_SALE");
  assert.equal((await quote()).source, "manual");
  await save({ price: "5" }, 409);
  await save({ price: "0", generation: 1 });
  assert.equal((await quote()).source, "default");
  const { history } = await admin(
    prices + "/history?itemId=" + itemId + "&customerId=" + customerId,
  );
  assert.equal(history[0].beforePrice, "X");
  assert.equal(history[1].afterPrice, "X");
});

test("VBA literals including skipped groups, truncation and extended range", async () => {
  const { words } = await import("../dist/erp/sales/words.js");
  for (const [total, expected] of Object.entries({
    0: "không đồng",
    "-0.9": "không đồng",
    15: "Mười lăm đồng",
    21: "Hai mười mốt đồng",
    105: "Một trăm lẻ năm đồng",
    1000001: "Một triệu không nghìn không trăm một đồng",
    "-15.99": "âm Mười lăm đồng",
    2147483647:
      "Hai tỷ một trăm bốn mười bảy triệu bốn trăm tám mười ba nghìn sáu trăm bốn mười bảy đồng",
    2147483648:
      "Hai tỷ một trăm bốn mười bảy triệu bốn trăm tám mười ba nghìn sáu trăm bốn mười tám đồng",
    "1000000000000000000000": "Một nghìn tỷ tỷ đồng",
  }))
    assert.equal(words(total).amount_in_words, expected);
  assert.equal(words("2147483648").words_rule_version, "extended_v2");
});

test("ephemeral preview, sale-only access, strict DTO, exact VAT, pinned reprint, net stock and replay", async (t) => {
  const { f, admin, user, anonymous, form, line, write } = await setup(t);
  await anonymous(path, { status: 401 });
  await user(path, { status: 403 });
  const create = cmd("create", { form });
  const count = () => f.scalar("SELECT COUNT(*) FROM sales_orders");
  const stock = () => f.scalar("SELECT on_hand FROM erp_stock_balances");
  const preview = await post(admin, "/preview", create);
  assert.equal(preview.total, "20.52");
  assert.equal(preview.words, "Hai mươi đồng");
  assert.equal(await count(), "0");
  const many = {
    ...create,
    form: { ...form, lines: Array(1000).fill({ ...line, qty: "0.0001" }) },
  };
  assert.equal((await post(admin, "/preview", many)).subtotal, "1.9");
  for (const endpoint of ["/preview", "/quotes", ""])
    await post(admin, endpoint, { ...many, pad: "a".repeat(3 * 1024 * 1024) }, 413);
  await write({ ...many, form: { ...many.form, lines: [...many.form.lines, line] } }, 400);
  const huge = await post(admin, "/preview", {
    ...create,
    form: {
      ...form,
      lines: Array(1000).fill({ itemId: line.itemId, qty: "1000000000", price: "1000000000" }),
    },
  });
  assert.equal(huge.total, "1080000000000000000000");
  assert.equal(huge.wordsRule, "vn_v3");
  assert.equal(await count(), "0");
  for (const qty of ["1e2", 0, "0", "1.00001", "1000000001"])
    await write({ ...create, form: { ...form, lines: [{ ...line, qty }] } }, 400);
  await write({ ...create, form: { ...form, total: "10" } }, 400);
  await write({ ...create, form: { ...form, lines: [{ ...line, quote: line.quote + "X" }] } }, 400);
  const { id, revision } = await write(create);
  assert.equal(revision, 1);
  assert.equal(await stock(), "10.0000");
  assert.equal((await write(create)).id, id);
  await write({ ...create, reason: "khác" }, 409);
  const confirm = cmd("confirm", { id, revision });
  assert.equal((await write(confirm)).revision, 2);
  await write(confirm);
  await write({ ...confirm, key: randomUUID() }, 409);
  assert.equal(await stock(), "9.0000");
  const pinned = () => admin(path + "/" + id + "/print?revision=2");
  const copy = await pinned();
  assert.equal(copy.words, preview.words);
  await f.pool.query("UPDATE sales_items SET name='Mới',default_price=20,default_revision=2");
  await write(cmd("hide", { id, revision: 2 }));
  assert.equal(await stock(), "10.0000");
  const hidden = await admin(path + "/" + id);
  const edit = { ...form, lines: [{ itemId: line.itemId, qty: "11", source: hidden.lines[0].id }] };
  await write(cmd("edit", { id, revision: 3, form: edit }), 409);
  await write(cmd("edit", { id, revision: 3, form: edit, keepPrices: true }));
  const show = cmd("unhide", { id, revision: 4 });
  await write(show, 409);
  await write({ ...show, allowNegative: true }, 409);
  const approval = (await post(admin, "/preview", show)).negativeReview;
  assert.ok(approval);
  await write({ ...show, allowNegative: true, negativeReview: "0".repeat(64) }, 409);
  await write({ ...show, allowNegative: true, negativeReview: approval });
  assert.equal(await stock(), "0.0000");
  await write(cmd("void", { id, revision: 5 }));
  assert.equal(await stock(), "10.0000");
  await write(cmd("void", { id, revision: 6 }), 409);
  assert.deepEqual(await pinned(), copy);
  assert.equal((await admin(path + "/" + id + "/versions")).rows.length, 6);
  await write(
    cmd("clone", {
      id,
      revision: 2,
      form: { ...edit, lines: [{ ...edit.lines[0], source: copy.lines[0].id }] },
    }),
    409,
  );
  const clone = await write(
    cmd("clone", {
      id,
      revision: 2,
      keepPrices: true,
      form: { ...edit, lines: [{ ...edit.lines[0], source: copy.lines[0].id }] },
    }),
  );
  assert.notEqual(clone.id, id);
  assert.equal((await admin(path + "/" + clone.id)).subtotal, "209");
  assert.equal(await stock(), "10.0000");
});

test("quote bound to actor, SKU and original customer across switch; stale retention explicit; replay rechecks grants", async (t) => {
  const { f, user, admin, customerId, itemId, line, form, write } = await setup(t);
  const other = randomUUID();
  await f.pool.execute(
    "INSERT INTO customers(id,code,name,kind,vat_enabled,code_provenance,created_at,updated_at) VALUES(?,'ALT','Khách B','individual',0,'erp_native',NOW(3),NOW(3))",
    [other],
  );
  await f.pool.query("UPDATE sales_items SET default_price=20,default_revision=2");
  const switched = cmd("create", { form: { ...form, customerId: other, vat: false } });
  await write(switched, 409);
  const saved = await write({ ...switched, keepPrices: true });
  const order = await admin(path + "/" + saved.id);
  assert.equal(order.lines[0].priceCustomerId, customerId);
  assert.equal(order.total, "19");
  for (const p of ["sales.view", "sales.create", "sales.price_override"])
    await f.pool.execute("INSERT INTO role_permissions VALUES('system-user',?)", [p]);
  assert.equal((await user("/api/erp/availability")).ready, true);
  await post(user, "", cmd("create", { form }), 400);
  const create = cmd("create", {
    form: { ...form, lines: [{ itemId, qty: "1", price: "1.2345" }] },
  });
  await post(user, "/preview?print=1", create, 403);
  const { id } = await post(user, "", create);
  const recovery = { key: create.key };
  assert.deepEqual(await post(user, "/reconcile", recovery), { saved: { id, revision: 1 } });
  assert.deepEqual(await post(admin, "/reconcile", recovery), { saved: null });
  await post(user, "/reconcile", { ...recovery, id }, 400);
  assert.equal((await user(path + "/" + id)).vatAmount, "0.09876");
  await user(path + "/" + id + "/print?revision=1", { status: 403 });
  await f.pool.query("DELETE FROM role_permissions WHERE permission_id='sales.price_override'");
  await post(user, "", create, 403);
  await post(user, "/reconcile", recovery, 403);
  await post(
    user,
    "",
    cmd("create", { form: { ...form, lines: [{ itemId, qty: "1", price: "0" }] } }),
    400,
  );
});

test("cashier: native report key, exact search, explicit VAT, current quote and shortage acknowledgement", async (t) => {
  const { f, user, customerId, itemId, form } = await setup(t);
  await f.pool.query("DELETE FROM erp_report_keys");
  const grant = async (code) =>
    f.pool.execute("INSERT INTO role_permissions VALUES('system-user',?)", [code]);
  for (const code of ["sales.view", "sales.create", "sales.confirm"]) await grant(code);
  const customer = (await user(path + "/customers")).rows.find((r) => r.id === customerId);
  assert.equal(customer.revision, 1);
  assert.equal((await user(path + "/items?q=so%20tay")).rows[0].id, itemId);
  const [q] = (await post(user, "/quotes", { customerId, itemIds: [itemId] })).rows;
  assert.equal(q.salesItemId, undefined);
  const entry = { itemId, qty: "6", quote: q.token };
  const staged = cmd("create", { form: { ...form, vat: false, lines: [entry, entry] } });
  await post(user, "", staged, 403);
  const rateRequest = cmd("create", { form: { ...form, vat: true, vatRate: 10, lines: [entry] } });
  await post(user, "/preview", rateRequest, 403);
  await f.pool.execute("UPDATE customers SET vat_rate=10 WHERE id=?", [customerId]);
  assert.equal((await post(user, "/preview", rateRequest)).total, "125.4");
  await f.pool.execute("UPDATE customers SET vat_rate=8 WHERE id=?", [customerId]);
  await grant("sales.vat_toggle");
  assert.equal((await post(user, "/preview", rateRequest)).total, "125.4");
  const preview = await post(user, "/preview", staged);
  assert.equal(preview.stock.length, 1);
  assert.equal(preview.stock[0].short, true);
  assert.equal(preview.stock[0].delta, "0");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_report_keys"), "0");
  const [saved, replayed] = await Promise.all([post(user, "", staged), post(user, "", staged)]);
  assert.deepEqual(saved, replayed);
  const { id } = saved;
  const overridden = await user(path + "/" + id);
  assert.equal(overridden.vat, false);
  assert.equal(overridden.customerVat, true);
  assert.equal(await f.scalar("SELECT COUNT(*) FROM erp_report_keys"), "1");
  assert.equal((await user(path + "?status=draft&q=PMH-")).rows[0].id, id);
  await user(path + "/" + id + "/versions", { status: 403 });
  const confirm = cmd("confirm", saved);
  const review = await post(user, "/preview", confirm);
  assert.equal(review.stock[0].after, "0");
  assert.equal(review.stock[0].shortage, "2");
  assert.equal(review.stock[0].requiresOverride, true);
  assert.equal(review.total, "228");
  await f.pool.query("UPDATE sales_items SET default_price=23,default_revision=2");
  assert.equal((await post(user, "", confirm, 409)).error.code, "PRICE_CHANGED");
  const kept = {
    ...confirm,
    keepPrices: true,
    allowNegative: true,
    negativeReview: review.negativeReview,
  };
  await post(user, "", { ...kept, allowNegative: false }, 409);
  await post(user, "", { ...kept, reason: " " }, 400);
  await post(user, "", kept);
  assert.equal(
    (await user(path + "?status=confirmed&q=" + encodeURIComponent(customer.name))).rows[0].total,
    "228",
  );
  assert.equal(await f.scalar("SELECT on_hand FROM erp_stock_balances"), "0.0000");
  await user(path + "/" + id + "?revision=1", { status: 403 });
  await f.pool.query(
    "DELETE FROM role_permissions WHERE permission_id='sales.confirm' AND role_id='system-user'",
  );
  await post(user, "", kept, 403);
});

test("reselected customer snapshots the reviewed name, revision and address together", async (t) => {
  const { f, admin, form, write, itemId } = await setup(t);
  const { id, revision } = await write(cmd("create", { form }));
  const print = (n) => admin(path + "/" + id + "/print?revision=" + n);
  const original = await print(1);
  await f.pool.query("UPDATE customers SET name='Đã đổi tên', address='Huế', revision=2");
  const edit = cmd("edit", {
    id,
    revision,
    form: {
      ...form,
      address: "Huế",
      lines: [{ source: original.lines[0].id, itemId, qty: "1" }],
    },
  });
  await write(edit, 409);
  edit.form.customerRevision = 2;
  const check = (s) =>
    assert.deepEqual([s.name, s.customerRevision, s.address], ["Đã đổi tên", 2, "Huế"]);
  check(await post(admin, "/preview", edit));
  await write(edit);
  await f.pool.query("UPDATE customers SET name='Khác', address='Hà Nội', revision=3");
  check(await admin(path + "/" + id));
  check(await print(2));
  assert.deepEqual(await print(1), original);
  const options = await admin(path + "/customer-options");
  assert.deepEqual(
    options.rows.map((row) => row.name),
    ["Đã đổi tên"],
  );
  assert.deepEqual((await admin(path + "/customer-options?q=ERP")).rows, []);
});

test("customer option pages contain each matching ID exactly once", async (t) => {
  const { f, admin, form, write, itemId } = await setup(t);
  const ids = Array.from({ length: 26 }, () => randomUUID());
  for (const [i, customerId] of ids.entries()) {
    await f.pool.execute(
      "INSERT INTO customers(id,code,name,kind,vat_enabled,code_provenance,created_at,updated_at) VALUES(?,?,'Cùng tên','individual',1,'erp_native',NOW(3),NOW(3))",
      [customerId, "PAGE-" + String(i).padStart(2, "0")],
    );
    await write(
      cmd("create", { form: { ...form, customerId, lines: [{ itemId, qty: "1", price: "19" }] } }),
    );
  }
  const first = await admin(path + "/customer-options?q=PAGE-");
  const second = await admin(path + "/customer-options?q=PAGE-&offset=25");
  assert.equal(first.more, true);
  assert.equal(second.more, false);
  assert.deepEqual(
    first.rows.map((row) => row.id),
    ids.slice(0, 25),
  );
  assert.deepEqual(
    second.rows.map((row) => row.id),
    ids.slice(25),
  );
});

test("manifest business IDs work for sales but cannot serve as retry keys", async (t) => {
  const id = "12345678-0000-0000-0000-000000000001";
  const { admin, form, write } = await setup(t, id);
  await post(admin, "/reconcile", { key: id }, 400);
  await write(cmd("create", { form, key: id }), 400);
  const saved = await write(cmd("create", { form }));
  assert.equal((await admin(path + "/" + saved.id)).customerId, id);
});

test("exact customer filter separates namesakes before paging and preserves CSV permissions", async (t) => {
  const { f, admin, user, form, write, customerId, itemId } = await setup(t);
  const other = randomUUID();
  await f.pool.execute(
    "INSERT INTO customers(id,code,name,kind,vat_enabled,code_provenance,created_at,updated_at) VALUES(?,'ALT','ERP customer','individual',1,'erp_native',NOW(3),NOW(3))",
    [other],
  );
  const [quote] = (await post(admin, "/quotes", { customerId: other, itemIds: [itemId] })).rows;
  await write(
    cmd("create", {
      form: { ...form, customerId: other, lines: [{ itemId, qty: "1", quote: quote.token }] },
    }),
  );
  const legacy = await write(cmd("create", { form }));
  await f.pool.execute(
    "UPDATE sales_order_versions v JOIN sales_orders o ON v.id=o.current_version_id SET v.customer_id=NULL,o.customer_id=NULL WHERE o.public_id=?",
    [legacy.id],
  );
  for (let i = 0; i < 10; i++) await write(cmd("create", { form }));
  await f.pool.execute("UPDATE customers SET active=0 WHERE id=?", [other]);
  const options = await admin(path + "/customer-options?q=ERP");
  assert.deepEqual(options.rows.map((r) => r.id).sort(), [customerId, other].sort());
  assert.deepEqual((await admin(path + "/customer-options?q=ALT")).rows, [
    { id: other, code: "ALT", name: "ERP customer" },
  ]);
  const filter = "?limit=10&from=2026-12-20&to=2026-12-20&vat=yes&status=draft&customerId=" + other;
  const filtered = await admin(path + filter);
  assert.equal(filtered.total, 1);
  assert.deepEqual(
    filtered.rows.map((row) => row.customerId),
    [other],
  );
  assert.equal((await admin(path + "?limit=10")).total, 12);
  assert.equal((await admin(path + "?customerId=" + other + "&vat=no")).rows.length, 0);
  await admin(path + "?customerId=invalid", { status: 400 });
  await user(path + "/customer-options", { status: 403 });
  await f.pool.query(
    "INSERT INTO role_permissions VALUES('system-user','sales.view'),('system-user','sales.export')",
  );
  assert.deepEqual(await user(path + filter + "&export=1"), filtered);
  await f.pool.query(
    "DELETE FROM role_permissions WHERE role_id='system-user' AND permission_id='sales.export'",
  );
  await user(path + filter + "&export=1", { status: 403 });
});

test("Website slip filters use Vietnam days, VAT and stable server pagination", async (t) => {
  const { admin, write, form } = await setup(t);
  await write(cmd("create", { form }));
  const list = await admin(
    path + "?from=2026-12-20&to=2026-12-20&vat=yes&sort=code&direction=asc&limit=10",
  );
  assert.equal(list.total, 1);
  assert.equal(list.rows[0].day, form.day);
  for (const filter of ["from=2026-12-21", "to=2026-12-19", "vat=no"])
    assert.equal((await admin(path + "?" + filter)).rows.length, 0);
  for (const filter of [
    "from=2026-02-30",
    "sort=unknown",
    "limit=500",
    "from=2026-12-20&to=2026-12-19",
  ])
    await admin(path + "?" + filter, { status: 400 });
});

test("per-slip VAT arithmetic", async () => {
  const { totals } = await import("../dist/erp/sales/words.js");
  assert.equal(totals("50000", true, 8, true).amount_in_words, "Năm mươi bốn nghìn đồng");
  assert.equal(totals("200", true, 10).grand_total, "220");
  assert.equal(totals("200", true).grand_total, "216");
  assert.equal(totals("200", false, 10).grand_total, "200");
  assert.equal(totals("1.2345", true, 5).vat_amount, "0.061725");
});

test("quick sale requires both grants, posts once, and leaves no draft on shortage", async (t) => {
  const { f, user, admin, form, line, write } = await setup(t);
  const body = cmd("create", { form, confirmNow: true });
  for (const code of ["sales.view", "sales.create"])
    await f.pool.execute("INSERT INTO role_permissions VALUES('system-user',?)", [code]);
  await post(user, "", body, 403);
  const shortage = cmd("create", {
    confirmNow: true,
    form: { ...form, lines: [{ ...line, qty: "12" }] },
  });
  assert.equal((await write(shortage, 409)).error.code, "STOCK_CONFLICT");
  assert.equal(await f.scalar("SELECT COUNT(*) FROM sales_orders"), "0");
  const review = await post(admin, "/preview", shortage);
  assert.equal(review.status, "confirmed");
  const accepted = { ...shortage, allowNegative: true, negativeReview: review.negativeReview };
  const pin = await write(accepted);
  assert.deepEqual(await write(accepted), pin);
  assert.equal(pin.revision, 1);
  assert.equal(await f.scalar("SELECT on_hand FROM erp_stock_balances"), "0.0000");
  await write(cmd("void", { ...pin, reason: "" }), 400);
  await write(cmd("void", pin));
  assert.equal(await f.scalar("SELECT on_hand FROM erp_stock_balances"), "10.0000");
});

test("batch sale status checks cumulative shortage, rolls back stale rows, replays once and reverses issued stock", async (t) => {
  const { admin, user, write, form, line, f } = await setup(t);
  const create = () => write(cmd("create", { form: { ...form, lines: [{ ...line, qty: "6" }] } }));
  const a = await create(),
    b = await create();
  const rows = [a, b].map(({ id, revision }) => ({ id, revision, key: randomUUID() }));
  const batch = { action: "confirm", reason: "Xác nhận bán", rows };
  const stock = () => f.scalar("SELECT on_hand FROM erp_stock_balances");
  const get = ({ id }) => admin(path + "/" + id);
  const checkSales = async (count) => {
    assert.equal(
      Number(await f.scalar("SELECT COALESCE(SUM(order_count),0) FROM erp_customer_month")),
      count,
    );
    assert.equal(
      Number(await f.scalar("SELECT COALESCE(SUM(customer_subtotal),0) FROM erp_customer_month")),
      114 * count,
    );
  };
  await checkSales(0);
  await post(user, "/batch", batch, 403);
  await post(
    admin,
    "/batch",
    {
      ...batch,
      rows: Array.from({ length: 26 }, () => ({
        id: randomUUID(),
        revision: 1,
        key: randomUUID(),
      })),
    },
    400,
  );
  await post(admin, "/batch", { ...batch, rows: [rows[0], rows[0]] }, 400);
  await post(admin, "/batch", { ...batch, action: "hide" }, 400);
  const review = await post(admin, "/batch/preview", batch);
  assert.deepEqual(review.rows[0].stock, []);
  assert.equal(review.rows[1].stock[0].shortage, "2");
  assert.equal(await stock(), "10.0000");
  await post(admin, "/batch", batch, 409);
  assert.equal((await get(a)).status, "draft");
  assert.equal(await stock(), "10.0000");
  rows[1].negativeReview = review.rows[1].negativeReview;
  assert.equal((await post(admin, "/batch", batch)).count, 2);
  assert.equal((await post(admin, "/batch", batch)).count, 2);
  assert.equal(await stock(), "0.0000");
  await checkSales(2);
  assert.equal((await get(b)).revision, 2);
  const cancel = {
    action: "void",
    reason: "Khách hủy",
    rows: [a, b].map(({ id }) => ({ id, revision: 2, key: randomUUID() })),
  };
  await post(admin, "/batch", { ...cancel, reason: "  " }, 400);
  await post(
    admin,
    "/batch",
    { ...cancel, rows: [cancel.rows[0], { ...cancel.rows[1], revision: 1 }] },
    409,
  );
  assert.equal((await get(a)).status, "confirmed");
  assert.equal(await stock(), "0.0000");
  await checkSales(2);
  await post(admin, "/batch", cancel);
  await checkSales(0);
  assert.equal(await stock(), "10.0000");
  for (const row of [a, b]) assert.equal((await get(row)).status, "void");
});

test("unvoid restores the same order, reporting period, sales totals and stock exactly once", async (t) => {
  const { admin, user, form, write, f, itemId, customerId } = await setup(t);
  const report = () => admin("/api/erp/reports?from=2026-01-01&to=2026-12-31");
  const check = async (count) => {
    const r = await report();
    assert.equal(r.orders.length, count);
    assert.equal(r.c, String(count * 19));
    assert.equal(r.d, String(count * 19));
    assert.equal(r.overview.revenue, String(count * 19));
    assert.equal(Number(await f.scalar("SELECT on_hand FROM erp_stock_balances")), 10 - count);
  };
  const draft = await write(cmd("create", { form }));
  const back = await write(cmd("unvoid", await write(cmd("void", draft))));
  assert.equal((await admin(path + "/" + draft.id)).status, "draft");
  await check(0);
  const confirmed = await write(cmd("confirm", back));
  const code = (await admin(path + "/" + draft.id)).code;
  await check(1);
  const canceled = await write(cmd("void", confirmed));
  await check(0);
  const another = await write(cmd("void", await write(cmd("create", { form }))));
  assert.equal(code, "PMH-1");
  assert.equal((await admin(path + "/" + another.id)).code, "PMH-2");
  const undo = cmd("unvoid", canceled);
  for (const permission of ["sales.view", "sales.void"])
    await f.pool.execute("INSERT INTO role_permissions VALUES('system-user',?)", [permission]);
  await post(user, "", undo, 403);
  const price = { itemId, customerId, defaultRevision: 1, reason: "Kiểm tra" };
  await admin("/api/erp/prices", {
    body: { ...price, price: "X", key: randomUUID(), generation: 0 },
  });
  assert.equal((await write(undo, 409)).error.code, "ITEM_NOT_FOR_SALE");
  await check(0);
  await admin("/api/erp/prices", {
    body: { ...price, price: "0", key: randomUUID(), generation: 1 },
  });
  const preview = await post(admin, "/preview", undo);
  assert.equal(preview.status, "confirmed");
  const restored = await write(undo);
  assert.equal(restored.id, draft.id);
  assert.equal((await admin(path + "/" + draft.id)).code, code);
  assert.deepEqual(await write(undo), restored);
  assert.deepEqual((await post(admin, "/reconcile", { key: undo.key })).saved, restored);
  await write(cmd("unvoid", restored), 409);
  await check(1);
  const canceled2 = await write(cmd("void", restored));
  await check(0);
  const group = {
    action: "unvoid",
    reason: "Bỏ hủy",
    rows: [canceled2, another].map((row) => ({ ...row, key: randomUUID() })),
  };
  const data = await post(admin, "/batch/preview", group);
  assert.deepEqual(
    data.rows.map((r) => r.status),
    ["confirmed", "draft"],
  );
  await post(admin, "/batch", group);
  await check(1);
  assert.equal((await admin(path + "/" + another.id)).status, "draft");
});

test("ERP search ignores mixed case in lists, options, stock, prices and saved snapshots", async (t) => {
  const { f, admin, form, write } = await setup(t);
  await f.pool.query("UPDATE customers SET name='Ánh Dương'");
  await f.pool.query("UPDATE sales_items SET barcode='AbC00123'");
  const draft = await write(cmd("create", { form }));
  const cases = [
    ["customers", "customers", "Ánh Dương"],
    ["sales-orders/customers", "rows", "Ánh Dương"],
    ["sales-orders/customer-options", "rows", "Ánh Dương"],
    ["sales-orders", "rows", "Ánh Dương"],
    ["prices", "customers", "Ánh Dương", "customer"],
    ["items", "items", "AbC00123"],
    ["stock", "rows", "AbC00123"],
    ["sales-orders/items", "rows", "AbC00123"],
    ["prices", "items", "AbC00123"],
  ];
  for (const [route, field, term, key = "q"] of cases) {
    const read = async (q) =>
      (await admin("/api/erp/" + route + "?" + key + "=" + encodeURIComponent(q)))[field].map(
        (r) => r.id,
      );
    const expected = await read(term);
    assert.equal(expected.length, 1, route);
    if (route === "sales-orders") assert.equal(expected[0], draft.id);
    for (const q of [
      term.toLowerCase(),
      term.toUpperCase(),
      term.toUpperCase().slice(0, 2) + term.slice(2).toLowerCase(),
    ])
      assert.deepEqual(await read(q), expected, route + " " + q);
    assert.deepEqual(await read("ZZ%_"), [], route);
  }
});

test("invoice overrides stay on the order and survive printing", async (t) => {
  const { admin, write, form, customerId } = await setup(t);
  const invoice = {
    companyName: "Công ty A",
    billingAddress: "Trụ sở",
    invoiceEmails: "a@example.org, b@example.org",
    taxCode: "001234",
  };
  const before = await admin("/api/erp/customers/" + customerId);
  await write(
    cmd("create", { form: { ...form, invoice: { ...invoice, invoiceEmails: "bad" } } }),
    400,
  );
  const draft = await write(cmd("create", { form: { ...form, invoice } }));
  const url = path + "/" + draft.id;
  assert.deepEqual((await admin(url)).invoice, invoice);
  assert.deepEqual((await admin(url + "/print?revision=1")).invoice, invoice);
  assert.deepEqual(await admin("/api/erp/customers/" + customerId), before);
});
