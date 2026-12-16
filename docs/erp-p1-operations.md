# ERP P1 — thao tác riêng và smoke workbook gốc

> Assume that the Excel VBA system is the source of truth.
>
> Do not redesign or rewrite business logic until every VBA module, macro, worksheet event, userform, formula and data flow has been identified, documented and mapped.

## Ranh giới an toàn

- P1 **không có đường chạy ghi production**. Không migrate, deploy, cutover hay tự cấp phiên đăng nhập bằng CLI này. Capability triển khai R0 vẫn `requiredMin:8`, `compatibleMax:9`, `migrateTarget:8`, `erpWrites:false`; migration001–009 không đổi.
- `preview` chỉ đọc file; không tạo pool, xác thực qua DB, staging hay bản ghi canonical. Không chạy macro hoặc tính lại công thức Excel.
- Các lệnh còn lại bắt buộc `--target isolated`, cấu hình cố định qua đường dẫn tuyệt đối `BIBI_PRIVATE_ENV_FILE`, DB tên `bibi_test_*`, host IP loopback `127.0.0.1`/`::1`, không socket. `NODE_ENV=production` trong process hoặc file cấu hình bị từ chối trước kết nối. Không suy ra môi trường từ hostname hoặc tên file workbook.
- Executable dùng profile writer schema9 **chỉ sau guard isolated**, không sửa capability triển khai. Các hệ thống staging khác chưa được cho phép.
- Pool riêng một connection: một writer, hàng chờ tối đa20, timeout lấy connection5giây; các write dùng khóa RBAC/ERP và kiểm tra schema/phiên/quyền hiện hành tại ranh giới transaction. Chưa có lệnh export; worker export thuộc bước kế tiếp, không được coi là đã triển khai ở đây.

## Phiên và cấu hình

`BIBI_PRIVATE_ENV_FILE` chứa cấu hình DB và `AUTH_*` hiện có, được đọc bằng `readPrivateEnvironment`, `readDbConfig`, `readAuthConfig`. Không truyền mật khẩu/JWT trên argv hoặc biến môi trường. Không có actor mặc định, `--actor-id`, login hay root secret mới.

Người vận hành nhận **access token ngắn hạn đã tồn tại** qua kênh riêng được duyệt, lưu nguyên token vào file tuyệt đối, regular, thuộc UID hiện tại, mode **0600**, không symlink kể cả thư mục cha. `--session-file` chỉ truyền đường dẫn. CLI gọi `AuthService.authenticate`; phiên hết hạn/thu hồi, tài khoản tắt hoặc mất quyền sẽ không được dùng lại. Không in token, raw lỗi SQL, thông tin kết nối, tên khách hàng hoặc dòng workbook vào receipt.

Receipt JSON mode0600 nằm dưới `.superpowers/erp-p1/operator-receipts/` được git-ignore; thư mục riêng0700. API kiểm thử cho phép directory riêng khác **bên trong `.superpowers/`**, cũng phải private; xác minh directory trước khi thao tác DB. Không commit receipt, token, cấu hình hay backup.

Input artifact JSON (kể cả manifest) giới hạn1MiB/file; access token tối đa16KiB. Batch lớn hơn giới hạn file này chưa có đường CLI streaming; không bỏ guard hoặc chia publication thành các commit một phần để vượt giới hạn.

## Lệnh

Chạy từ repo root, sau `npm --prefix backend run build`:

```sh
node backend/dist/erp/cli.js preview --file /absolute/source/workbook.xlsm
```

Không cần DB hoặc phiên cho preview. Exit0 nghĩa preflight đạt, **không** có nghĩa đã import hoặc đối soát được chứng nhận. Exit2 là business refusal/đối soát chưa đạt; exit1 là input/auth/guard/lỗi thao tác, nội dung lỗi đã redacted. Giữ receiptPath để truy vết; nếu không tạo được receipt, không xem đó là kết quả thành công. Khi kết quả commit không rõ do lỗi kết nối, kiểm tra trạng thái/replay bằng cùng operation key; không tạo key mới để thử lại mù quáng.

Các lệnh DB đều thêm `--target isolated --session-file /absolute/private/session` và đặt **chỉ đường dẫn cấu hình** vào `BIBI_PRIVATE_ENV_FILE`:

```text
reconcile --batch <file-version-UUID> --manifest /absolute/private/manifest.json
publish --batch <file-version-UUID> --operation-key <stable-key> --mapping-version <version> --backup-receipt /absolute/private/backup.json --reconcile-receipt /absolute/private/reconcile.json --approval /absolute/private/approval.json
rebuild
cleanup --dry-run
```

- `reconcile` bắt buộc manifest gốc đã duyệt; chỉ batch ID không đủ để tạo bằng chứng mới. Nếu Excel thêm cột giá trùng ô đã tạo trên ERP, giữ giá ERP (kể cả trạng thái dùng mặc định). Trước khi duyệt `publish`, xem `priceDifferenceCount` và mở `result.priceDifferences` trong receipt riêng tư: dòng và cột trang SP tính từ 1, giá Excel và giá ERP (`null` là dùng mặc định). Không in chi tiết giá ra stdout hay xuất tên khách hàng. Nếu giá thay đổi sau đối soát, chạy lại và duyệt receipt mới.
- `publish` nhận backup JSON chứa `receiptHash` và receipt `reconcile` đã lưu. Backend kiểm tra proof đã persist, hash, DB identity/schema/revision, artifact backup/restore, expiry và ACL; không tin JSON do caller tự khai. Backup phải còn hạn tại verification **và commit**.
- `approval.json` mode0600 có schema bên dưới. Actor phải trùng phiên hiện hành; batch, source SHA, mapping, cả hai hash và hạn phải khớp trước khi gọi publisher. Hạn operator approval là **hạn admission của lệnh**, không thay thế hạn backup tại commit. Không có dịch vụ ký approval mới.
- Batch cần được staging bằng workflow nhập riêng đã được duyệt trước; CLI này không có lệnh staging hoặc sửa giá. Chủ workbook phải sửa các giá mặc định thiếu/sai thành giá trị dương trước khi staging; không tự bù giá. Mapping theo dòng đầu/cuối/token phải giữ nguyên manifest/source version: KH từ dòng2, SP từ dòng2, header giá theo cột, LS theo dòng/token, NK từ dòng4. Khi tên trùng, địa chỉ/VAT lấy từ dòng khách hàng khớp đầu tiên; giá lấy từ header giá khớp cuối cùng. Không đổi ID theo vị trí sau khi restage; thay đổi raw evidence cần duyệt lại.
- `rebuild` dựng và kiểm tra **candidate không activate**; không chuyển aggregate generation đang live.
- Publish có giới hạn all-or-nothing hiện hành: 25.000 staged rows, 16 MiB JSON, 1.000 chứng từ trong toàn bộ tệp. Retry giữ nguyên key/payload và được kiểm tra quyền lại; không xóa replay key/tombstone.

### Nhập lại workbook trong giai đoạn chạy song song

Ngay từ lần nhập đầu, hai mã khách chỉ khác chữ hoa/thường (ví dụ `C1` và `c1`) sẽ chặn cả lô với lỗi `CUSTOMER_CODE_DUPLICATE`. Kiểm tra lại bảng liên kết; không gộp hai khách hoặc đổi mã đã công bố để xử lý lỗi.

1. Tiếp tục ghi nghiệp vụ trong Excel. Mỗi lần nhập, chọn **nguyên workbook** `.xlsm`/`.xlsx` mới nhất, gồm các sheet nghiệp vụ và báo cáo/tồn kho đã lưu kết quả tính. Không tách từng sheet hoặc chỉ gửi các dòng mới. Excel vẫn là nguồn chuẩn; chưa bật ghi ERP công khai.
2. Chạy preflight, rồi dùng workflow staging đã duyệt với cùng `datasetId`. Tệp khác SHA cần phiên bản nguồn mới; giữ nguyên ID nghiệp vụ của khách hàng, SKU, đơn, phiếu và các dòng đã công bố, kể cả khi vị trí dòng đổi. Tệp cùng SHA và cùng bằng chứng staging trả về lô cũ, không thêm dòng.
3. Nếu gặp `ERP_REIMPORT_REVIEW_REQUIRED`, dừng cả lô. Danh sách rà soát chỉ có nhóm lỗi và tọa độ nguồn: đã sửa, bị thiếu, bị ẩn, được bỏ ẩn hoặc không xác định được ID duy nhất. Dòng thiếu trỏ về workbook đã công bố; các nhóm còn lại trỏ về tệp đang nhập. Không có tên khách, mã hàng, số tiền hoặc UUID trong danh sách này. Sửa dữ liệu/mapping ở nguồn rồi chạy lại; nếu thay đổi là có chủ đích, chuyển người có thẩm quyền xử lý, không đổi UUID để lách kiểm tra.
4. Chạy `reconcile` theo manifest của tệp mới. Đối chiếu toàn bộ tệp mới với số Excel đã lưu trong chính tệp đó, không cộng các tổng của hai phiên bản. Khi đối soát đạt, tạo backup có kiểm chứng và approval mới rồi chạy `publish`. Chỉ bản ghi mới tạo dữ liệu nghiệp vụ; bản ghi giữ nguyên được dùng lại và giữ UUID cũ. Lỗi ở bất kỳ bước kiểm tra trong giao dịch công bố nào sẽ hủy toàn bộ giao dịch, không công bố từng phần.
5. Gửi lại cùng tệp đã công bố không nhân bản dữ liệu. Ưu tiên dùng lại đúng operation key và bằng chứng công bố còn hiệu lực; việc hết hạn hoặc mất quyền không cho phép thực hiện lại thao tác.

```json
{
  "approvedBy": "current-authenticated-user-UUID",
  "batchId": "file-version-UUID",
  "sourceSha256": "64-lowercase-hex",
  "mappingVersion": "approved-version",
  "action": "publish",
  "expiresAt": "ISO-8601-time",
  "backupReceiptHash": "64-lowercase-hex",
  "reconcileReceiptHash": "64-lowercase-hex"
}
```

## Workbook thật: negative acceptance, không sửa file

```sh
node backend/dist/erp/cli.js preview --file /home/ubuntu/repos/erp-analysis/workbook.xlsm
```

Kết quả đúng là **exit2**, chính xác **34 `DEFAULT_PRICE_REQUIRED`**, canonical writes0; SHA256 bằng file trước/sau. Cached baseline C/D phải ghi276 customer-month cells,70 product keys, tổng khách **910383000**, tổng sản phẩm **906583000**. Hai report-only codes `a11` và `8938565196437`:500 units/3060000; không biến thành active SKU hoặc stock movement.

Các con số này là **bằng chứng cached baseline**, `certified:false`, `reconciliationCertified:false`, không chứng nhận full reconciliation, không thay thế đối chiếu mapping/UUID/stock/receipt sau publish. Nếu thiếu cache hoặc báo cáo có khoảng trống làm mất dòng, receipt báo baseline unavailable, không tự thay số0. Q7 giữ nguyên dual totals khác biệt nguồn và chỉ chứng nhận ending stock, không dựng opening balance hoặc lịch sử tồn kho giả. Q8 lưu amount-in-words và phiên bản/quy tắc nguồn (provenance) bất biến; rendering/in ấn được hoãn sang giai đoạn sau. Không tự bù giá vào workbook thật.

Full publish smoke chỉ dùng **synthetic fixture** có default prices đã điền từ lúc tạo fixture (`backend/test/helpers/erp-import-source.mjs`). Test đi qua staging, CLI reconcile, native backup+restore proof, approval, CLI publish, replay và đối soát sau publish. Đây không phải corrected import của workbook thật.

## Retention và legal hold

**Chỉ `cleanup --dry-run`. Không có xóa hoặc compact thật.** Chưa có chính sách owner/legal và authority legal-hold đủ điều kiện để cho phép phá hủy dữ liệu.

- Một lần đọc tối đa500 candidates **tổng cộng**, operation trước rồi phần budget còn lại cho failed/cancelled staging.
- Operation: state hoàn tất, chưa tombstone, result đã hết hạn. Không xóa/đổi result, replay keys, audit, versions, ledger hay lineage. Hết hạn vẫn trả `OPERATION_RESULT_EXPIRED`, tuyệt đối không chạy lại action.
- Staging: state3/4, incident đóng quá30ngày, không legal hold ở batch hoặc linked job. Incident chưa đóng, hold và published batch không là candidate.
- Candidate chỉ để xem xét, **không là quyền xóa**. Operation chưa có authority legal-hold đầy đủ; receipt ghi `not-configured`. Window đủ500 có thể còn dữ liệu khác; không phải inventory toàn bộ, không tự paginate bằng cách xóa.
- Đề xuất7năm cho nghiệp vụ/version/ledger/lineage,90ngày full operation result rồi tombstone vĩnh viễn,30ngày failed staging sau đóng incident,7ngày export file **chưa phải chính sách được duyệt**. Export/retention phá hủy vẫn tắt; legal hold luôn thắng.

Không dùng CLI này để thực hiện production cleanup, rollback hoặc recovery. Backup/restore được kiểm chứng là điều kiện publish trong fixture; cutover/rollback thật cần các gate và thẩm quyền riêng.

## Điều kiện bật tìm kiếm SKU

Sau khi schema009 có mặt, chỉ nghiệm thu tìm kiếm khi `probeErpDatabase` trả `skuSearchEligibility: "ready"`. Bước kiểm tra dữ liệu SKU chỉ đọc và dùng trước nghiệm thu, không chạy trong mỗi lượt tìm kiếm. `"unverified"` (chưa có schema hoặc không đọc được bảng) và `"inconsistent"` đều chặn nghiệm thu.

Index tìm tên bắt đầu bằng `active`: thao tác lưu trữ/xóa SKU trong tương lai phải đặt `active=0` cùng transaction với timestamp; P1 chưa có thao tác đó. Import P1 chỉ chèn SKU mới không có timestamp lưu trữ/xóa. Nếu dữ liệu lệch, tìm kiếm vẫn loại SKU đó nhưng không bảo đảm ngưỡng đọc; không tự sửa dữ liệu trong probe.

Báo cáo sản phẩm đọc bảng tổng hợp theo tháng, sau đó tra UUID công khai một lần cho mỗi mã báo cáo khác nhau trong cùng snapshot. Mỗi lô tra tối đa 500 mã qua khóa chính; MySQL có thể tạo bảng tạm chỉ cho danh sách đầu vào này, không phải cho dữ liệu báo cáo.

## Benchmark tải và điều kiện mở rộng (Task 17)

Nếu bài đo bị gián đoạn, loại bỏ kết quả của lượt đó. Trước khi đo lại, xác nhận worker xuất dữ liệu và truy vấn DB của lượt cũ đều đã dừng. Lấy lại được khóa chưa đủ để kết luận việc này.

### Thiết kế cấp quyền cho writer khi có hàng chờ

- Hàng chờ không cấp quyền. Giao dịch confirm lấy khóa chia sẻ trên hàng `roles.id='system-admin'` (hàng hệ thống do seed tạo, được bảo vệ); thay đổi quyền và thu hồi phiên lấy khóa độc quyền trước khi khóa user/session. Không dùng quyền trong token thay cho quyền đọc trong giao dịch. Thiếu hàng khóa thì từ chối ERP. Không chạy writer mới cùng binary quản trị cũ chưa dùng giao thức này.
- Thứ tự của confirm: RBAC → user/session (chia sẻ) → phiếu → SKU theo ID tăng dần → bộ đếm mã phiếu → khóa revision/projection. Revision toàn cục vẫn cấp theo thứ tự commit; cùng SKU, cùng bộ đếm hoặc cùng revision vẫn có thể chờ nhau. Publish/rebuild giữ độc quyền để không đan xen với confirm. Staging tách lane, giữ tuần tự theo cơ chế cũ để bảo vệ dataset.
- Đọc lại user/session/quyền tại ranh giới commit. Thu hồi hoàn tất trước writer hoặc phiên hết hạn trước kiểm tra cuối thì writer không ghi nghiệp vụ hay audit; thu hồi đến sau khi writer đã lấy khóa phải chờ writer kết thúc. Timeout phải fail closed.
- Không tăng tổng 7 connection của harness: pool tương tác chung 5, lane job 1, collector 1. Giới hạn đồng thời 4 lượt đọc (gồm Website) và 2 confirm trước khi lấy connection; ưu tiên confirm đang chờ khi có chỗ. Luôn còn ít nhất 1 chỗ cho confirm khi đọc bão hòa và ít nhất 3 chỗ cho đọc khi confirm bão hòa. Mỗi hàng chờ hữu hạn 20. Export chạy trước trong worker riêng, đóng connection rồi mới chạy staging; hai job dùng chung ngân sách 1 connection, không chạy chồng. Quota hosting chưa xác minh vẫn chặn duyệt mở rộng.
- Phân loại `POOL_ACQUIRE_TIMEOUT` khi hết hạn chờ và `POOL_QUEUE_FULL` khi hàng chờ đầy. Đo riêng thời gian xếp hàng, lấy connection, tổng thời gian gọi SQL theo thao tác (không tính xếp hàng/lấy connection), chờ khóa và giữ transaction. Export giữ tối đa 500 dòng/trang; receipt ghi thay đổi heap/external theo trang và RSS đỉnh toàn worker.

Chọn pool tương tác 5 vì ở 4 lượt đo trước, 2 connection đọc khiến p95 lấy connection đọc lên 296–851 ms, riêng thời gian chờ khóa quyền của confirm chỉ khoảng 1 ms p95 và p95 lấy connection confirm không quá 37 ms. Giữ tối đa 2 confirm đồng thời, không dành chết 2 connection cho confirm khi không có lượt ghi.

Chỉ chạy trên MariaDB/MySQL **test loopback**, schema ngẫu nhiên `bibi_test_*` do harness tạo rồi dọn. Không dùng biến cấu hình DB của ứng dụng, workbook thật, dữ liệu khách thật hoặc máy production. Build backend từ thư mục gốc trước khi chạy:

```sh
npm --prefix backend run build
node scripts/erp-p1-load.mjs --verify-harness
node scripts/erp-p1-load.mjs --scale 10 --years 1 --seconds 1800 --seed 20261213 --output .superpowers/erp-p1/load-10x.json
node scripts/erp-p1-load.mjs --scale 100 --years 5 --seconds 1800 --seed 20261213 --output .superpowers/erp-p1/load-100x-5y.json
```

Receipt JSON mode 0600 không ghi đè. Dùng đường dẫn khác khi chạy lại. Fixture nạp trực tiếp bằng INSERT chỉ để tạo dữ liệu tải, không phải cách nhập dữ liệu nghiệp vụ. Fixture 10× có 3.890 phiếu, 42.160 dòng hiện hành, 670 SKU và 290 khách; 100×/5 năm có 194.500 phiếu và 6.324.000 phiên bản dòng. Seed tạo nhóm nóng (50% phiếu/khách, 20% dòng/SKU), dữ liệu ẩn/hủy, phiên bản lùi ngày, giá reset và mã chỉ có trên báo cáo.

### Khóa kiểm thử tải

Chạy bốn profile tuần tự (hai mức tải trên mỗi engine) từ cùng commit sạch trên một máy test Linux dành riêng. Mỗi lượt đo build lại backend từ archive của commit dưới khóa, không dùng `dist` sẵn có. Chỉ dùng receipt có cùng commit và hash runtime, seed đúng, số đo hợp lệ và các khoảng đo không chồng lấn.

Harness dùng `flock` của util-linux; lượt khác đang giữ khóa chung toàn máy thì dừng với `ERP_P1_RUN_BUSY`. Không xóa file `/tmp/bibi-erp-p1-host-v1.lock` và không chạy build, test hoặc tác vụ nặng khác trong lúc đo. Nếu bị `ERP_P1_RUN_RECOVERY_REQUIRED`, kiểm tra không còn tiến trình benchmark, worker xuất file, tác vụ Docker/DB hay diễn tập mồ côi từ lượt trước, rồi mới chạy `flock -xn /tmp/bibi-erp-p1-host-v1.lock rm -- /tmp/bibi-erp-p1-host-v1.active` để xóa dấu lượt bị gián đoạn. Không dùng receipt của lượt đó.

Máy test có nhiều CPU hơn hosting production (1 core); qua ngưỡng trên máy test không phải xác nhận đủ tải production. Hosting MariaDB 10.11.20 có 2 GiB RAM, 40 entry process, 1.024 IOPS, hạn mức đĩa DB khoảng 6,6 GiB và khoảng 6,5 GiB đĩa trống toàn host theo số liệu cung cấp. Chưa biết `max_user_connections`. Với 100×/5 năm, bản dump khoảng 1,35 GB không chứng minh đủ đĩa: phải kiểm tra phần trống cho cả backup và restore (schema nguồn và đích, index, log và dữ liệu tạm) trước khi duyệt.

Đây là đo ở **ranh giới service**, không phải API/UI end-to-end. Harness ghi lượt đọc đầu tiên (không xóa cache của DB), baseline không có job, rồi tải gồm 20 client ERP, lượt đọc catalogue công khai, staging chunk 250 (theo packet budget hiện hành) và export theo trang 500 dòng trong tiến trình riêng. Receipt ghi thời gian và RSS đỉnh của worker, thời gian lấy connection reader/writer riêng, chờ khóa, và giữ transaction từ BEGIN đến COMMIT/ROLLBACK. Harness còn ghi retry, số truy vấn theo kích thước phiếu, fingerprints không có giá/tên/ID thô, EXPLAIN không hint, kích thước data/index/backup và bộ đếm I/O/undo của instance test. Kết quả dump chỉ là số byte, không thay proof restore. Đối soát lại projection từ nguồn và kiểm tra revision ngay sau confirm; lỗi và mismatch phải bằng 0.

Ngưỡng p95/p99 (ms): search và price 300/1.000, history 50 phiếu 300, monthly 800/2.000, confirm 1.000/3.000, write transaction 200 (không tính acquire). Export 42.160 dòng ≤30s và RSS ≤128 MiB; p95 Website không tăng quá 10%. Không coi lượt chạy dưới 1.800s là đạt gate. Tổng giới hạn 7 connection như thiết kế trên; tính thêm connection của provisioner/backup và các process khác trước khi so với **≤70% quota host đã xác minh**. Khi chưa có quota, receipt luôn chặn capacity signoff; `max_connections` của fixture không phải quota hosting. Không bỏ kiểm tra quyền để cải thiện SLO; nếu khóa RBAC là nút thắt, dừng và review giao thức grant/revoke riêng.

Xin owner bật slow-query log với ngưỡng 0,2s nếu hosting hỗ trợ. Không có quyền thì dùng fingerprint ứng dụng và EXPLAIN staging; không chạy `SET GLOBAL`. Theo dõi p95 quá ngưỡng 3 cửa sổ 5 phút liên tiếp, index/data >2, đĩa >70%, queue, deadlock và mismatch. Khi hơn 5 triệu facts hoặc không đạt budget/quota, review archive bất biến theo năm **cùng DB**, test restore và đọc xuyên năm trước khi duyệt. Giữ FK/UNIQUE của bảng live; không partition live theo năm mặc định. Chỉ xem xét partition cho archive không FK sau khi kiểm chứng engine và đo chi phí index/write trước khi bỏ index. Retention giữ theo Task 15; không xóa dữ liệu nghiệp vụ khi chưa có phê duyệt pháp lý.
