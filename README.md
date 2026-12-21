# SCCTLM_Font

> **Bản 0.3.0:** xem [nội dung cập nhật và hướng dẫn sử dụng chi tiết](HUONG-DAN-SU-DUNG.md).

Công cụ thiết kế **font chữ tiếng Việt, font family và variable font** trực tiếp ngay trên **Adobe Illustrator** (Windows & macOS). Panel CEP lấy nét vector cubic Bézier từ Illustrator, lưu project dạng UFO v3 (`.scctlm`), hỗ trợ 134 ký tự tiếng Việt với hai chế độ dấu, soi & kerning 60fps, quản lý nhiều master và xuất font OpenType hoàn chỉnh bằng compiler sidecar `fontTools`/`ufo2ft` viết bằng Python. Giao diện đồng bộ với hệ sinh thái `SCCTLM`.

## Tính năng nổi bật

- **Vẽ & lấy nét vector trực tiếp từ Illustrator:** nhập `PathItem`, `CompoundPathItem`, `GroupItem` với đầy đủ tay nắm cubic Bézier; đồng bộ 2 chiều qua nút **Gửi sang AI** lên artboard `SCCTLM_Editing`; hệ guides chuẩn `SCCTLM_Guides` (`baseline`, `origin`, `advance`, `ascender`, `descender`, `xheight`, `capheight`).
- **Bảng mã Unicode & 134 ký tự tiếng Việt:** đủ 134 ký tự NFC dựng sẵn (67 hoa + 67 thường) cùng bộ dấu, số & dấu câu, Latin cơ bản và ô Unicode tùy chỉnh. Hỗ trợ song song 2 chế độ: **gán trực tiếp** từ vector Illustrator hoặc **ghép tự động Component + Anchor**, cho phép chỉnh tay độ lệch từng cặp chữ–dấu (lưu trong `<lib> com.scctlm.componentDeltas`) mà không mất khi tạo lại.
- **Soi & Kerning 60fps:** bộ câu mẫu tiếng Việt có sẵn (giãn chữ, dấu, cặp kerning quan trọng, đoạn văn) và tự lưu câu mẫu vào `lib.plist`; kéo chỉnh kerning từng cặp chữ/dấu trên canvas; kerning groups chuẩn `public.kern1.`/`public.kern2.`; chỉnh LSB/RSB/độ rộng chữ gốc tự lan truyền sang chữ ghép; Undo/Redo.
- **Font Family & Variable Font:** quản lý đa master (`Light` ↔ `Bold`), kiểm tra tương thích điểm & contour toàn diện, **Auto-Fixer** có Undo (chuẩn hóa winding, sắp xếp contour, xoay điểm bắt đầu, nâng line → cubic, tách component), thanh trượt xem trước Variable 60fps, tự nội suy sinh `Regular (400)` khi chỉ có 2 master.
- **Xuất font chuẩn OpenType (sidecar `fontTools`/`ufo2ft`):** Static `.otf` (CFF), bộ Static Family `.otf` (mọi instance có tên), Variable `.ttf` (`gvar`) và tùy chọn Variable `.otf` (`CFF2`); tự tính `OS/2.usWinAscent`/`usWinDescent` từ bounding box thực để tránh cắt dấu hoa tiếng Việt; chế độ **Bản test nhanh (Dev)** tránh lỗi khóa file trên Windows và cache `AdobeFnt*.lst` của Illustrator.
- **Dùng thử ngay:** tích hợp sẵn bộ font viết tay tiếng Việt **SCCTLM TayViet Demo** (234 glyph, 3 master `Light 300` / `Regular 400` / `Bold 700`) và nút **Tạo Artboard Demo** dựng bảng specimen vector trực tiếp trên Illustrator.

## Yêu cầu & Cài đặt

### Yêu cầu

- **Adobe Illustrator CC 2022+** (`26.0+`, CEP 10–12) trên Windows hoặc macOS.
- **Node.js 20+** (khuyến nghị Node 22) và `npm ci` theo `package-lock.json`.
- **Python 3.11+** và [`uv`](https://docs.astral.sh/uv/) để build compiler sidecar từ `compiler/pyproject.toml` + `uv.lock`.
- Khi dùng panel (không phải build), chỉ cần sidecar đã đóng gói tại `bin/compiler/scctlm-font-compiler.exe` (Windows) hoặc `bin/compiler/scctlm-font-compiler` (macOS).

### Build & cài bản dev

Cài đặt dev bật `PlayerDebugMode` (CSXS 9–14) và liên kết `dist/` vào thư mục CEP extension của người dùng. Bản phát hành chính thức sẽ cài ZXP có chữ ký; không bật `PlayerDebugMode` trên máy người dùng cuối.

**Windows (PowerShell 7+):**

```powershell
# 1. Build compiler sidecar (Python 3.11+ & uv)
pwsh -File compiler/build-exe.ps1

# 2. Build panel (tsc + Vite, đồng thời copy bin/ vào dist/)
npm ci
npm run build

# 3. Cài / gỡ bản dev
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/install-dev-win.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/uninstall-dev-win.ps1
```

**macOS:**

```bash
# 1. Build compiler sidecar (Python 3.11+ & uv)
bash compiler/build-mac.sh

# 2. Build panel
npm ci
npm run build

# 3. Cài / gỡ bản dev
bash scripts/install-dev-mac.sh
bash scripts/uninstall-dev-mac.sh
```

Sau khi cài, khởi động lại Illustrator và mở **Window > Extensions > SCCTLM Font**. Vì extension liên kết tới `dist/`, mỗi lần chạy lại `npm run build` panel đã cài sẽ được cập nhật tại chỗ; đóng/mở lại panel (và khởi động lại Illustrator nếu sửa manifest hoặc file `.jsx`).

## Hướng dẫn sử dụng nhanh

Panel có 4 tab: **Ký tự**, **Soi & Kerning**, **Masters**, **Dự án**. Thanh trên cùng hiển thị trạng thái kết nối Illustrator, tài liệu hiện tại, chọn nhanh **Master** và nút **Xuất font…**.

### Thử nhanh trong 30 giây

1. Mở tab **Dự án** → bấm **Nạp Font Demo** để nạp `SCCTLM TayViet Demo` (Regular + Light/Bold masters) vào panel.
2. Chuyển sang tab **Soi & Kerning** → kéo thanh trượt trong **Xem trước Variable** để xem nội suy 60fps, hoặc nhập **Tiêu đề Artboard Demo** rồi bấm **Tạo Artboard Demo** để dựng artboard `SCCTLM_Demo_Specimen` trực tiếp trong tài liệu Illustrator đang mở.
3. Có thể bấm **Gửi sang AI** trên một ô ký tự để vẽ outline lên artboard `SCCTLM_Editing` kèm guides.

### Bước 1 — Tạo Guides & nhập nét từ Illustrator

Mở tài liệu Illustrator và chuyển sang tab **Ký tự**:

1. **Tạo Guides:** tạo layer `SCCTLM_Guides` bị khóa với các đường guides metric gắn theo artboard hiện tại (`baseline`, `origin`, `advance`, `ascender`, `descender`, `xheight`, `capheight`).
2. **Lấy nét đang chọn:** chọn path, compound path hoặc group trong Illustrator rồi bấm để trích xuất toàn bộ đơn vị glyph. Nếu vùng chọn có nhiều đơn vị, dùng ô **Đơn vị glyph đang chọn** để xem từng đơn vị; outline hiển thị trong **Xem trước outline**.
3. Nhập **Tên glyph** và **Unicode hex** (ví dụ `0041`) nếu muốn đặt tên/mã thủ công.
4. Trong **Bảng mã Unicode**, chọn ô ký tự đích rồi bấm **Gán từ AI** để gán trực tiếp (Mode A). Với nhiều đơn vị cùng lúc, nhập chuỗi vào ô **Chuỗi, ví dụ ABCDEF hoặc Tiếng Việt** và bấm **Gán hàng loạt** — các đơn vị được sắp theo thứ tự từ trái sang phải, từng hàng từ trên xuống.
5. Chọn một ô đã có glyph và bấm **Gửi sang AI** để vẽ lại outline cubic lên artboard `SCCTLM_Editing` với guides metric. Bấm tiếp **Lấy nét đang chọn** để nhập lại nét đã chỉnh.

### Bước 2 — Tạo 134 chữ tiếng Việt & tinh chỉnh Anchor / dấu

1. Vẽ đủ chữ gốc (`a e i o u y d` và chữ hoa tương ứng) cùng các dấu kết hợp (zero-width, ví dụ `◌̀`, `◌́`, `◌̂`, `◌̆`, `◌̛`, `◌̣`…).
2. Chọn glyph cơ sở, mở khung **Anchor & dấu phụ** bên dưới bảng mã:
   - Thêm anchor bằng danh sách (`top`, `bottom`, `horn`, `ogonek`, `stroke` cho chữ gốc; `_top`, `_bottom`, `_horn`, `_ogonek`, `_stroke`, `top` cho dấu) rồi bấm **Thêm anchor**.
   - **Nhấp đúp canvas** để đặt anchor tại vị trí con trỏ, **kéo** để di chuyển; bấm **Xóa anchor** để bỏ.
3. Bấm **Tạo 134 chữ Tiếng Việt** để sinh toàn bộ glyph ghép khả dụng trong một lần ghi atomic. Các ô đã có nét trực tiếp được giữ nguyên; ô ghép hiển thị trạng thái **Thành phần**, ô bị thay vector AI hiển thị **Ghi đè**.
4. Tinh chỉnh dấu từng chữ: chọn glyph ghép, cuộn tới **Dịch dấu theo glyph**, nhập `dx`/`dy` hoặc dùng nút mũi tên để dịch từng thành phần; độ lệch được lưu cố định trong glyph nên không mất khi tạo lại.
5. Muốn thay một chữ ghép bằng nét vẽ tay: vẽ/select nét trong Illustrator, chọn ô đó và bấm **Gán từ AI** (thay thành phần bằng vector AI, không ảnh hưởng glyph khác). Bấm **Tách** để chuyển glyph ghép thành outline trực tiếp Mode A.

### Bước 3 — Soi câu mẫu, chỉnh LSB/RSB & Kerning

Chuyển sang tab **Soi & Kerning**. Điều chỉnh **Cỡ chữ**, **Zoom** (50%–200%), **Giãn dòng**, **Tracking**, **Chế độ** (`Đoạn văn` / `Waterfall`) và **Nền soi chữ** (`Tối` / `Sáng`).

- **Chuỗi soi chữ:** chọn câu mẫu có sẵn (`Giãn chữ — HHOOHH`, `Giãn chữ — nnnonn`, `Dấu Tiếng Việt`, `Cặp kerning quan trọng`, `Đoạn văn Tiếng Việt`) hoặc nhập văn bản tùy chỉnh; bấm **Lưu tùy chỉnh** để lưu vào `lib.plist` (danh sách bên dưới cho phép mở lại hoặc xóa bằng `✕`).
- **Kerning:** bấm vào **khe giữa hai glyph** trên canvas để chọn cặp, hoặc chọn từ danh sách **Điều hướng cặp**. Kéo ngang tại khe để chỉnh giá trị cặp, hoặc nhập trực tiếp **Giá trị cặp (ngoại lệ riêng)**. Khi cặp đang kế thừa từ nhóm, chỉnh sửa sẽ tạo ngoại lệ riêng; bấm **Xóa ngoại lệ** để dùng lại kerning nhóm. Chỉnh **Giá trị nhóm** cho cặp `public.kern1.` × `public.kern2.` nếu muốn thay đổi đồng loạt.
- **Kerning groups & metric glyph:** chọn glyph trong **Metric glyph** để chỉnh **LSB**, **RSB**, **Độ rộng** (nhập số hoặc kéo trực tiếp tay nắm trên canvas). Gán **Nhóm kern 1 (trái)** / **Nhóm kern 2 (phải)** hoặc tạo nhóm mới bằng hậu tố + nút `+`. Tích **Khóa glyph ghép khỏi tự lan metric từ glyph gốc** nếu không muốn chữ ghép nhận lại LSB/RSB từ chữ gốc.
- **Undo/Redo:** nút **Hoàn tác** / **Làm lại** trong khung **Kerning & metric** (hoặc phím tắt).

| Phím tắt / thao tác | Chức năng |
|---|---|
| `Ctrl/Cmd + Z` | Hoàn tác kerning/metric |
| `Ctrl/Cmd + Shift + Z` hoặc `Ctrl/Cmd + Y` | Làm lại |
| `Alt + ←` / `Alt + →` | Giảm / tăng kerning cặp đang chọn 10 đơn vị font |
| `Alt + Shift + ←` / `Alt + Shift + →` | Giảm / tăng kerning cặp đang chọn 1 đơn vị font |
| Kéo khe giữa hai glyph | Chọn cặp và chỉnh kerning liên tục |
| Kéo tay nắm bên cạnh glyph | Chỉnh LSB / RSB / độ rộng |

Các phím tắt kerning hoạt động khi canvas soi chữ đang được focus (bấm vào canvas trước).

### Bước 4 — Làm Font Family & Variable Font

Chuyển sang tab **Masters**:

1. **Trục:** mặc định có trục `wght` (100–900, mặc định 400). Chỉnh `Tên`, `Min`, `Mặc định`, `Max`; thêm trục mới (`wdth`, `slnt` hoặc tag 4 ký tự tùy chỉnh) rồi bấm **Thêm trục**.
2. **Masters:** chọn master đang làm việc ở thanh **Master** trên cùng hoặc trong danh sách chip. Nhập tên và vị trí trục trong ô **Nhân bản master thành** rồi bấm **Nhân bản Master** để tạo master mới (sao chép glyph, group và kerning làm điểm bắt đầu). Chỉnh vị trí master hiện tại bằng các ô trục (`wght`).
3. **Instance tĩnh có tên:** bấm **Thêm instance**, đặt **Style** và vị trí trục cho từng instance dùng khi xuất Static Family.
4. **Tương thích điểm:** bảng tự so sánh mọi glyph giữa các master (số contour/point, loại segment, thứ tự contour, CFF winding, điểm bắt đầu, anchor/component, nhóm kerning). Glyph lỗi hiện badge nguyên nhân kèm nút xử lý nhanh:
   - **Tự sửa lỗi điểm (Auto-Fix)** hoặc **Tự sửa** cho từng glyph — có **Hoàn tác** / **Làm lại**.
   - **Tách component tất cả master** — chuyển component sang outline đồng nhất ở mọi master.
   - **Nâng line → cubic** — chuyển đoạn thẳng sang cubic với tay nắm 1/3–2/3.
   - **Đồng bộ nhóm** — chuẩn hóa `groups.plist` giữa các master.
   - **Đánh dấu trên AI** — hiển thị vị trí lệch trên artboard Illustrator để sửa tay.
5. **Lưu dự án (.designspace)** / **Mở dự án** ghi hoặc đọc `font.designspace` cùng các thư mục `masters/<Style>.ufo`.
6. **Xem trước Variable:** ở tab **Soi & Kerning**, khi có từ 2 master trở lên sẽ xuất hiện thanh **Xem trước Variable** với thanh trượt trục, preset instance có tên và nút phát/bounce; outline, anchor, độ lệch dấu, metric và kerning được nội suy realtime trong JS.

### Bước 5 — Xuất font

Bấm **Xuất font…** (thanh trên cùng) hoặc **Xuất OTF tĩnh…** (tab **Dự án**). Hộp thoại **Trình biên dịch font** có 3 tab:

| Tab | Định dạng | Ghi chú |
|---|---|---|
| **OTF tĩnh** | Static `.otf` (CFF) | Một master; xuất từ thư mục UFO v3 (`.scctlm`) |
| **Family tĩnh** | Bộ `.otf` (CFF v1) | Nội suy mọi instance có tên từ DesignSpace (`ufoProcessor` + `fontMath`) |
| **Variable Font** | `.ttf` (`gvar`, mặc định) + tùy chọn `.otf` (`CFF2`) | Xuất `fvar`, `STAT`, `gvar`/`CFF2`, `HVAR`; thiếu master mặc định (ví dụ `Regular 400`) sẽ được tự nội suy |

Các bước trong hộp thoại:

1. Kiểm tra **Metadata font** (`Tên family`, `Tên style`, `Phiên bản`, `Nhà thiết kế`, `Bản quyền`, `UPM`, `Ascender`, `Descender`) và **Xem trước metric dọc** (`yMax`, `yMin`, `usWinAscent`, `usWinDescent` — tự tính từ glyph thực, kể cả dấu xếp chồng từ component).
2. Khi đang chỉnh lặp trên Illustrator, bật **Bản test nhanh (Dev) — tên family tự tăng** (ví dụ `MyFont Dev 001`) và/hoặc tích **Xuất vào thư mục Document Fonts**. Chế độ này tránh khóa file `EBUSY`/`EACCES` trên Windows và cache `AdobeFnt*.lst` của Illustrator; bấm **Hậu tố tiếp** để tăng nhanh phiên bản.
3. Chọn đường dẫn dự án và đầu ra: tab **OTF tĩnh** dùng **Thư mục dự án UFO v3 (.scctlm)** + **Đường dẫn .otf đầu ra**; tab **Family tĩnh** dùng **Tệp DesignSpace v5 (.designspace)** + **Thư mục xuất các instance .otf của family**; tab **Variable Font** dùng **Đường dẫn Variable .ttf (gvar, mặc định)** và tùy chọn **Xuất thêm Variable .otf (CFF2)**. Với Family/Variable, masters và designspace hiện tại được lưu trước khi biên dịch.
4. Xem mục **Kiểm tra trước khi xuất** (với OTF tĩnh, bấm **Kiểm tra lại** nếu cần): lỗi chặn gồm contour hở, anchor lỗi, Unicode trùng, tiền tố nhóm sai, vòng lặp component, thiếu `.notdef` (compiler tự sinh `.notdef` tạm trong bộ nhớ, không sửa UFO gốc).
5. Bấm **Xuất .otf** / **Xuất family (.otf)** / **Xuất Variable Font**. Sau khi thành công, dùng **Mở thư mục** hoặc **Xem trước font**. Nếu tệp đầu ra đang bị khóa, hộp thoại gợi ý **Xuất thành Bản test nhanh (Dev)** hoặc **Dùng tên tệp mới**.

## Kiến trúc & Phát triển

### Sơ đồ 3 lớp

```text
┌──────────────────────────────┐
│  CEP Panel (React + Vite)    │  src/App.tsx, src/ui/*, src/core/*
│  Tab Ký tự / Soi & Kerning   │  UFO v3 store, diacritic composer, kerning,
│  Masters / Dự án             │  compatibility fixer, variable interpolator
└──────────────┬───────────────┘
               │ temp JSON handoff (%TEMP%/scctlm-font-ipc/<hex>.{req,res}.json)
               │ chỉ truyền token 32-hex qua evalScript(), kiểm tra document id/name
┌──────────────▼───────────────┐
│  ExtendScript Bridge (ES3)   │  host/bridge.jsx       — đọc selection, tạo guides
│  host/bridge.jsx             │  host/bridge-draw.jsx  — vẽ glyph / artboard demo
│  host/bridge-draw.jsx        │  host/json2.jsx        — JSON ES3 không dùng eval
└──────────────┬───────────────┘
               │ stdin/stdout + file JSON kết quả
┌──────────────▼───────────────┐
│  Compiler Sidecar (Python)   │  compiler/cli.py — preflight, static/family/variable
│  fontTools + ufo2ft          │  bin/compiler/scctlm-font-compiler[.exe]
└──────────────────────────────┘
```

- **Panel:** Vite xuất bundle IIFE không dùng ES module (`base: './'`) để chạy trên `file://` của CEP; `index.html` áp CSP `script-src 'self'; object-src 'none'`.
- **Bridge:** `evalScript` chỉ nhận token hợp lệ; dữ liệu trao đổi qua file JSON trong `Folder.temp/scctlm-font-ipc`, có kiểm tra đường dẫn và khóa tài liệu (`DOCUMENT_CHANGED` nếu người dùng đổi tài liệu).
- **Sidecar:** `preflight.py` kiểm tra UFO trước khi biên dịch; `vietnamese_features.py` tính metric dọc an toàn tiếng Việt và bơm GSUB `ccmp`/GPOS `kern`, `mark`, `mkmk`; `var_compile.py` dựng font biến thiên.

### Cấu trúc thư mục chính

| Đường dẫn | Vai trò |
|---|---|
| `CSXS/manifest.xml` | Manifest CEP 11/12 (`ILST`, `com.scctlm.font.panel`, Node.js + mixed context) |
| `index.html` | Điểm vào của panel với CSP nghiêm ngặt |
| `host/bridge.jsx`, `host/bridge-draw.jsx`, `host/json2.jsx` | Cầu nối ExtendScript ES3 đọc/vẽ trong Illustrator |
| `src/App.tsx`, `src/ui/` | Giao diện panel: bảng Unicode, Anchor editor, Soi & Kerning, Masters, Export modal |
| `src/core/` | UFO v3 store, biến đổi tọa độ, diacritic composer, batch assign, kerning store, compatibility checker/Auto-Fixer, DesignSpace store, variable interpolator |
| `src/data/` | Danh mục Unicode, 134 preset tiếng Việt NFC, đặc tả dấu kết hợp, câu mẫu soi chữ |
| `src/bridge/` | CEP client single-flight, Node fs adapter, compiler runner, thao tác OS an toàn |
| `compiler/` | Sidecar Python (`cli.py`, `preflight.py`, `vietnamese_features.py`, `var_compile.py`), `pyproject.toml`, `uv.lock`, script đóng gói PyInstaller và pytest |
| `scripts/` | `install-dev-win.ps1`, `uninstall-dev-win.ps1`, `install-dev-mac.sh`, `uninstall-dev-mac.sh`, `build-demo-font.py` |
| `fixtures/` | Project demo `SCCTLM_TayViet_Demo.scctlm` và font mẫu đã biên dịch trong `fixtures/demo-export/` |
| `tests/` | Bộ test Vitest |

### Lệnh kiểm thử & tiện ích

```bash
npm test                                  # Vitest: UFO store, transform, 134 preset, diacritic, kerning, compiler runner…
npx tsc --noEmit                          # Kiểm tra kiểu TypeScript
cd compiler && uv run --frozen pytest     # Test compiler Python (compile tiếng Việt, bảo mật, variable/family)
python scripts/build-demo-font.py         # Tạo lại fixtures/SCCTLM_TayViet_Demo.scctlm và font demo
npm run build                             # tsc --noEmit + Vite build, copy host/, CSXS/, icons/, bin/ và fixtures/SCCTLM_TayViet_Demo.scctlm
```

- `npm run dev` chỉ dùng để xem trước giao diện trong trình duyệt (không có CEP API/Node runtime).
- `Nạp Font Demo` và các thao tác lưu/xuất cần mở panel trong Adobe Illustrator (CEP Node runtime). `npm test` không cần Illustrator hay `ufoLib2` trên máy.
