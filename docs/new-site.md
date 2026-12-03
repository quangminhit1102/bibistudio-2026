# Tạo một site mới từ nền tảng này

Một site là một repo riêng: bản sao của repo này, trong đó thư mục `site/` được thay bằng nội dung của thương hiệu mới. Phần lõi (`src/`, `backend/`, `ops/`, `scripts/`) giữ nguyên và nhận bản sửa từ repo gốc bằng `git merge`.

Trạng thái: các bước 1 đến 3 đã kiểm chứng trên máy phát triển (tạo site từ bộ site trống, `node scripts/check.mjs static`, `node scripts/check.mjs admin`, build cPanel); các lệnh merge ở bước 4 đã thử trên một cặp repo mẫu nhỏ, chưa thử với một repo site thật. Chưa có site thứ hai nào được deploy lên hosting; xem mục "Chưa tách" trước khi lên kế hoạch.

## 1. Tạo repo và thư mục `site/`

```bash
git clone <repo gốc> ten-site-moi
cd ten-site-moi
git remote rename origin platform      # repo gốc, để nhận bản sửa của lõi
git remote add origin <repo của site mới>
npm ci

git rm -r -q site                       # bỏ nội dung của site cũ
node scripts/new-site.mjs               # tạo site/ từ bộ site trống
```

`node scripts/new-site.mjs` chép `tests/fixtures/site-blank` vào `site/` và sửa các đường dẫn tương đối tới `src/platform`. Lệnh từ chối chạy khi `site/` còn tồn tại.

## 2. Điền nội dung của site

### Responsive images (optional)

`site/performance.config.ts` may declare an image allowlist, widths, AVIF/WebP quality
and named `scopes`. Missing configuration, missing scopes and unknown images use
the original `<img>`. Development and preview builds also warn and use originals
when the optional build dependency `sharp` is unavailable; CI and `npm run build`
require it when images are configured.

Scopes belong to the site. `home`, `about`, `catalogue`, `collections` and `journal`
are page pools; `collection:<category slug>` is loaded only for that collection.
The default site derives home and collection pools from its bundled catalogue.
New or changed database images outside those pools safely keep their originals
until the site configuration is rebuilt to include them.

There are no image preload hints yet (Task 11). Future hints must use the selected
responsive source's `imagesrcset`, `imagesizes` and `type`, rather than preloading
the original alongside a responsive variant.

| File                         | Nội dung                                                                                                  |
| ---------------------------- | --------------------------------------------------------------------------------------------------------- |
| `site/site.config.ts`        | Tên, domain (`https://`, không có đường dẫn), ngôn ngữ, liên hệ, SEO, font, tên admin và các module admin |
| `site/catalogue.config.ts`   | Thuộc tính sản phẩm, cách nhóm sản phẩm trong một bộ sưu tập, phần riêng của trang từng bộ sưu tập        |
| `site/customers.config.ts`   | `extraFields`: các trường mở rộng của khách hàng dùng chung cho form, chi tiết, file mẫu và import Excel  |
| `site/locales/vi.json`       | Từ điển mặc định dạng JSON phẳng: chữ giao diện, nội dung home/about/contact và mẫu SEO. Thiếu/thừa khóa làm test/build lỗi |
| `site/locales/en.json`       | Chỉ cần khi `locales` có `en`; cùng tập khóa với VI. Giá trị rỗng dùng VI ngay khi biên dịch, không tải thêm VI lúc chạy |
| `site/pages/home.tsx`        | Thân trang chủ (nhận `products`), `about.tsx` và `contact.tsx` tương tự                                   |
| `site/theme.css`             | Màu, bo góc và font                                                                                       |
| `site/assets/brand-logo.tsx` | `BrandMark` và `BrandLogo`                                                                                |
| `site/tests/`                | Tuỳ chọn: test Vitest cho riêng site, chạy cùng `node scripts/check.mjs admin`                            |

Từ điển đi qua `src/platform/site.ts`: JSON mặc định định kiểu `MessageKey` và tài nguyên i18next; `messageKeys` trong `src/platform/site-contract.ts` quy định tập khóa bắt buộc. Khi thêm khóa dùng chung, cập nhật hợp đồng, JSON của mọi locale đã cấu hình và `tests/fixtures/site-blank/locales/vi.json`. Test/build từ chối khóa thiếu hoặc thừa. Site một locale chỉ cần từ điển mặc định. `/en` dùng đoạn locale tùy chọn của route công khai, tải riêng EN hiệu lực (giá trị rỗng dùng VI lúc biên dịch), giữ liên kết công khai có `/en` và tạm noindex. Admin không bản địa hóa, `/en/admin` trả 404; English trong bộ chọn vẫn tắt đến PR 3.

Module admin: liệt kê trong `admin.modules` những gì site cần. Các mã hợp lệ là `content`, `products`, `inventory` (cần `products`), `customers`, `sales`, `analytics`, `accounts`, `audit`, `notifications`, `settings`, `components`. Module không được liệt kê thì mất khỏi menu và đường dẫn của nó chuyển về bảng điều khiển; API phía server của module đó vẫn chạy.

Tên, tên ngắn, domain, số điện thoại và email của site không được trùng một từ thông dụng có trong mã lõi (ví dụ tên ngắn "Example"): test ranh giới sẽ coi mọi chỗ xuất hiện từ đó là giá trị của site bị viết cứng.

Loại sản phẩm và bộ sưu tập không khai trong code: thêm trong admin (`/admin/products/types`, `/admin/products/categories`).

Trường khách hàng cố định nằm trong lõi; trường riêng của site khai trong `site/customers.config.ts`, đọc qua `src/platform/site.ts`. Site trống có sẵn file này với `extraFields: []`. Ví dụ:

```ts
import { defineCustomers } from "../src/platform/site-contract";

export default defineCustomers({
  extraFields: [
    {
      key: "customerCode",
      label: "Mã khách",
      type: "text",
      importHeaders: ["Mã KH"],
    },
  ],
});
```

Mỗi trường có `key` ổn định, `label`, `type` là `text`, `number` hoặc `boolean`; `importHeaders` là danh sách tiêu đề Excel thay thế, không bắt buộc. Giá trị lưu dưới khóa tương ứng trong `customers.extra`, không cần thêm cột SQL. Tối đa 30 khóa, mỗi giá trị chuỗi tối đa 500 ký tự. Form, chi tiết, file mẫu và parser import lấy các trường cố định cộng trường site qua `src/features/admin/customers/fields.ts`; không sửa lõi để thêm trường. Giữ các key đã dùng khi cập nhật site để dữ liệu cũ tiếp tục được hiển thị đúng.

Riêng import, địa chỉ tối đa 1 KiB, ghi chú tối đa 2 KiB và tổng `extra` tối đa 2 KiB, tính theo JSON UTF-8 đã serialize (kể cả escape). Các trường tên, đại diện, điện thoại và email vẫn có giới hạn ký tự tương ứng cột SQL, cộng ngân sách byte riêng trong `backend/src/content/customer-import.ts`. Tổng ngân sách từng trường và phần envelope cho 1.000 dòng cho ra giới hạn request 7.861.064 byte (dưới 8 MB); client kiểm tra trước khi gửi. File Excel vẫn tối đa 2 MB. Các giới hạn import không thay đổi CRUD khách hàng hoặc dữ liệu `extra` cũ được giữ lại khi cập nhật.

## 3. Kiểm tra và build

```bash
node scripts/check.mjs static           # kiểu, lint, ảnh catalogue
node scripts/check.mjs admin            # test admin và test của site
npm run dev                             # xem site ở http://localhost:5173
npm run build                           # đóng gói bản phát hành
```

`npm run check` chạy mọi giai đoạn, gồm cả backend và trình duyệt (cần Docker). Cách chuẩn bị DB local, biến môi trường và deploy: [build-and-deploy.md](build-and-deploy.md).

## 4. Nhận bản sửa của lõi từ repo gốc

Commit mọi thay đổi trước (kể cả file mới trong `site/`), rồi:

```bash
git fetch platform
git merge --no-commit platform/main

# Giữ nguyên site/ của bạn, bỏ mọi thay đổi repo gốc làm trong site/ của nó:
git reset -q HEAD -- site
git checkout -- site
git clean -fdq -- site

node scripts/check.mjs static && node scripts/check.mjs admin
git commit
```

- `git merge` có thể báo xung đột trong `site/`; ba lệnh ngay sau đó giải quyết hết các xung đột ấy bằng bản của bạn. Xung đột ngoài `site/` nghĩa là repo của site đã sửa lõi: sửa tay như một lần merge thường.
- `git clean` xoá file chưa commit trong `site/`, nên phải commit trước khi bắt đầu.
- Lõi thêm một khóa chữ mới hoặc một file bắt buộc: bước kiểm tra báo tên khóa hoặc đường dẫn bị thiếu; thêm vào `site/` rồi mới `git commit`.
- Không sửa lõi trong repo của site. Cần đổi lõi thì sửa ở repo gốc rồi merge về, nếu không các lần merge sau sẽ xung đột.

## Bộ site trống và job `blank-site`

`tests/fixtures/site-blank` là site nhỏ nhất mà lõi chấp nhận, bật đủ mọi module admin. Job CI `blank-site` (`node scripts/check.mjs blank-site`) kiểm tra kiểu, chạy toàn bộ test admin và build cPanel với `SITE_DIR=tests/fixtures/site-blank`, rồi kiểm tra bản build mang tên của site đó. Job này đỏ nghĩa là lõi vừa phụ thuộc vào site mặc định; khi lõi thêm một khóa chữ hay một file bắt buộc cho site, phải thêm vào bộ site trống trong cùng PR.

Test trong `tests/admin` phải đúng với mọi site. Điều chỉ đúng với một site (domain, số điện thoại, thuộc tính sản phẩm, nội dung trang chủ) đặt trong `site/tests/`.

Muốn thử một site khác mà không thay `site/`: `node scripts/new-site.mjs sites/thu` rồi đặt `SITE_DIR=sites/thu` cho `npm run dev`, `npm run test:admin` hoặc `npm run build:cpanel`. Thư mục site phải nằm trong repo.

## Chưa tách

- **Dữ liệu mẫu và ảnh:** sản phẩm và bài viết mẫu (`src/data`), ảnh trong `public/catalogue`, `public/journal`, và `public/favicon.svg`, `public/bibi-logo.svg`, `public/zalo.png` vẫn là của site gốc và đi theo mọi bản build. Site mới phải thay các file này trong `public/` và nhập dữ liệu của mình qua admin. Việc chuyển chúng vào `site/` chờ sửa xong dữ liệu ảnh trên production ([content-image-refs.md](content-image-refs.md)).
- **Deploy:** workflow production, đường dẫn hosting và công cụ deploy cPanel vẫn mang giá trị của site gốc. Site mới cần hosting, secret và biến repo riêng, và phải sửa các giá trị đó theo [build-and-deploy.md](build-and-deploy.md) cho tới khi phần deploy đọc cấu hình từ `site/`.
- **Tên kỹ thuật nội bộ** có `bibi` (biến môi trường `BIBI_`, cookie, header, khóa lưu trữ) giữ nguyên; coi đó là tên mã của nền tảng.
- **Ngôn ngữ:** giao diện công khai đọc từ `locales/*.json` qua `src/platform/site.ts`; admin vẫn chỉ có tiếng Việt. Nội dung DB và SEO song ngữ hoàn chỉnh nằm ngoài PR nền tảng này.

## Hợp đồng locale và kiểm tra payload

Site mới chỉ cần `locales/vi.json`, với `defaultLocale: "vi"` và `locales: ["vi"]`.
Không cần thư mục `messages/`, adapter TypeScript cũ hoặc `en.json` không cấu hình.
Khi thêm locale, khai mã trong `site.config.ts` rồi tạo `locales/<mã>.json` đủ cùng
tập khóa và placeholder `{name}` như từ điển mặc định. Build Vite kiểm tra thiếu,
thừa khóa và file ngay cả khi bỏ qua TypeScript. Không đặt JSON trong `public/`.

Chỉ `src/platform/site.ts` là cửa vào locale cho lõi; không import trực tiếp
`@site/locales/*` hay đường dẫn tương đối tới `site/` trong component/hook.
`SITE_DIR` chọn cùng thư mục cho dev/build/test. Vite phát mỗi từ điển hiệu dụng
thành một module JS có hash, được import bất đồng bộ. VI khởi động chỉ tải VI;
EN chỉ tải EN đã gộp fallback lúc build, không tải thêm VI. Cache được giữ trong
một lần chạy ứng dụng; đổi locale không remount cả trang.

URL mặc định không có tiền tố; `/en/...` chỉ dành cho các route công khai. Admin
không được dịch; `/en/admin` trả 404. Switcher chỉ liệt kê các locale đã cấu hình,
đổi ngôn ngữ khi người dùng chọn và không gây fetch khi hover. Prefetch route có chủ đích có thể tải từ điển
nhưng không được đổi locale đang hiển thị. Trang EN ngoài blog dùng canonical EN
ngay cả khi noindex; chỉ trang đủ điều kiện và được xuất bản mới có hreflang đối ứng.
PR 3 cấu hình BiBi `seo.indexableLocales: ["vi", "en"]`; site trắng vẫn chỉ có VI.
Trang thiếu bản dịch thô vẫn noindex, không có EN trong sitemap/hreflang.
Thay đổi cấu hình nguồn không thay thế phê duyệt bản dịch hay kích hoạt hosting.
Tự nhận diện lần đầu là tùy chọn `i18n.autoDetect` của site: site trắng không bật,
chỉ có một locale, không tải từ điển EN hay hiển thị lựa chọn EN. Site bật tùy chọn
phải khai `fallbackLocale` đã cấu hình. Quyết định chỉ chạy trên client trước mount,
không đổi SSR, không thêm `Vary`/điều hướng HTTP. Lựa chọn được lưu chỉ khi trình
duyệt quyết định ngôn ngữ, chuyển đổi tường minh hoặc truy cập URL có tiền tố hợp lệ;
route bị loại, chưa đủ bản dịch, lỗi hoặc timeout không ghi đè lựa chọn sau này.
Trang tĩnh cần SEO title/description EN thô, sản phẩm cần name/description EN
thô; không lấy fallback VI hoặc SEO override làm bằng chứng dịch. Blog EN luôn
noindex, canonical/ngôn ngữ/metadata VI, không có hreflang hoặc sitemap EN.
`SeoContext` bắt buộc `translate` và `defaultTranslate`, tạo qua
`seoContextFor(context)`; React cần provider tường minh. API sản phẩm có
`seo_title_en`, `seo_description_en`, `short_description_en`; admin giữ nguyên
VI và có hai trường SEO English tùy chọn. Chạy thủ công
`node scripts/check.mjs e2e i18n` cùng blank-site và gate pixel/DOM trong
[i18n-visual.md](i18n-visual.md); không coi kết quả test là phê duyệt bản dịch.
Xem [i18n-foundation-seo.md](i18n-foundation-seo.md) cho provenance PR 1,
không dùng lại receipt PR 1 như một receipt PR 2.

```bash
node --test scripts/new-site.test.mjs scripts/site-html.test.mjs scripts/site-boundary.test.mjs scripts/site-locales-bundle.test.mjs
I18N_BUILD_DIR=dist-cpanel node --test scripts/site-locales-bundle.test.mjs
SITE_DIR=tests/fixtures/site-blank node scripts/check.mjs blank-site
npm run check
```

Không đặt `I18N_BUILD_DIR` thì bộ bundle test luôn dùng fixture hermetic, không
phụ thuộc artifact có sẵn. Khi đặt biến, đường dẫn phải chứa `.vite/manifest.json`
(ví dụ `dist-cpanel` hoặc `<bản đóng gói>/frontend`); chọn `SITE_DIR` tương ứng nếu
không phải site mặc định. Gate kiểm tra cạnh import tĩnh/chuyển tiếp, dictionary
async còn truy cập được, bản sao eager/raw và thiếu chunk. Kích thước báo là tổng
gzip riêng từng file JS/CSS trong closure, khử trùng lặp, không phải tổng cả thư
mục assets. `entryStatic` chỉ gồm entry + import tĩnh; `startupStatic` cộng closure
app/router tải ngay khi khởi động, tránh che chi phí bằng tách dynamic import.
So sánh main/candidate bằng cùng phép đo; không áp ngân sách byte tùy ý. Phần tăng
hợp lệ là i18next/react-i18next và glue đã đo, không phải EN hoặc hai bản VI.
