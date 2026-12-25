# SCCTLM Font 0.3.1: nội dung cập nhật và hướng dẫn sử dụng

## Phần 1. Có gì mới

### Mới ở bản 0.3.1
- **Bố cục dọc** khi dock bảng hẹp ở bên trái; sửa lỗi mất menu chuột phải ở bố cục này.
- **Sửa chữ gốc, chữ có dấu đổi theo** (ví dụ sửa `e` thì é, ê, ế, ể đổi theo).
- **Dấu chữ hoa:** chỉnh cỡ và vị trí mọi dấu trên chữ hoa một lần.
- **Shape chồng nhau** được tô đen và gộp làm một khi xuất OTF.
- Nhập mã Unicode để thêm ký tự chưa có trong các bộ sẵn.
- Nút **VI / EN** đổi ngôn ngữ (mới dịch một phần).
- Mở hoặc chuyển sang file `.ai` của dự án nào thì bảng chuyển theo dự án đó.
- Nút **Chọn…** cho các đường dẫn khi xuất font.
- Auto-Fix bỏ được mọi điểm thừa nằm giữa cạnh thẳng.
- Trục variable font được giới hạn theo các master; báo chữ nào chưa khớp và lệch ở đâu.

Bản 0.3.1 đã qua kiểm tra kiểu, 244 bài test giao diện, 36 bài test trình xuất font và build. Các mục mới **chưa được thử trong Illustrator**, nên sao lưu dự án trước khi dùng.

Các mục dưới đây là của bản 0.3.0.

### Giao diện
- Giao diện mới màu đen, đỏ, trắng, chữ Inter.
- Bốn tab: **Vẽ chữ, Kern, Master, Dự án**.
- Hàng trên có **Mới, Mở, Lưu, Xuất font**. Hàng dưới có nút chọn master, đường dẫn dự án, **Đọc file** và **Mở thư mục**.
- Lưới chữ ba cột, chỉnh được **Cỡ ô** và **Cỡ xem** (hoặc Ctrl + lăn chuột).
- Mọi ô xem trước dùng chung một tỉ lệ và một đường chân chữ, nên chữ hiện đúng kích thước lúc nhập.

### Vẽ chữ bằng artboard
- Mỗi bộ chữ có một file `.ai` riêng, mỗi chữ một artboard: `artboards/<master>/<bộ>-<master>.ai`, ví dụ `KyHieu-Light.ai`.
- Bấm đúp vào một ô chữ để mở đúng artboard của chữ đó. File hoặc artboard chưa có thì được tạo.
- **Tự đồng bộ:** lưu file `.ai` bằng Ctrl+S, extension tự đọc và cập nhật chữ.
- Nút **Đọc file:** lưu file `.ai` đang sửa, đọc chữ vào font và lưu dự án.

### Tiếng Việt và dấu
- Mục **Dấu Việt** trong cột Bộ chữ, chia theo từng dấu.
- Sửa chữ gốc (ví dụ `a`) thì độ rộng của các chữ có dấu đi theo.
- Đồng bộ một dấu (ví dụ dấu mũ của `â`) sang các chữ khác dùng dấu đó.

### Kerning
- Tùy chọn chỉ kern, khóa LSB/RSB để không làm lệch chữ gốc.
- Gợi ý kern và tạo nhóm kern cho chữ có dấu.
- Canh khoảng cách tự động.

### Master và xuất font
- Nút **+ Master**, đổi tên master.
- Danh sách **Tương thích điểm** ghi chữ thuộc mục nào, thiếu ở master nào, có nút **Đi tới chữ**, **Chép sang master thiếu** và **Kiểm tra lại**.
- Gói cài có sẵn trình xuất font, người dùng không phải cài Python.

### Lưu, xóa, phím tắt, cập nhật
- Chọn thư mục khi lưu lần đầu; lần sau **Lưu** ghi thẳng vào đó. Mở extension lại thì dự án gần nhất tự mở.
- Xóa chữ bằng chuột phải hoặc phím Delete, có hỏi lại và sao lưu trước.
- Khi bảng extension đang được chọn, phím tắt thuộc về bảng; bấm lại vào vùng vẽ thì trở về Illustrator.
- Nút **Cập nhật** luôn nằm cạnh tên phần mềm; bấm một lần là cài bản mới nếu có.

### Tình trạng kiểm thử
Bản này đã qua kiểm tra kiểu, 207 bài test tự động và build.

**Đã thử trong Illustrator trên Windows** (trên bản sao dự án): tạo font mới, mở dự án, đổi tên master, Auto-Fix và nút Tự sửa, Chép sang master thiếu, xuất Variable Font, Đọc file, nhấn đúp mở artboard, tự đồng bộ khi lưu, xóa chữ, Ctrl+R, khóa chỉnh kern trên bản nội suy, mở các tab.

**Chưa thử:** nút và thanh báo cập nhật khi có bản phát hành, và toàn bộ trên macOS.

## Phần 2. Cài đặt

Yêu cầu: Adobe Illustrator 2022 trở lên.

### Cài từ mã nguồn (Windows)
Cần Node.js 20 trở lên, và Python 3.11 trở lên cùng `uv` để đóng gói trình xuất font.

```powershell
pwsh -File compiler/build-exe.ps1
npm ci
npm run build
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/install-dev-win.ps1
```

Tắt hẳn Illustrator rồi mở lại, vào **Window > Extensions > SCCTLM Font**.

### Cài từ mã nguồn (macOS)
Cần Node.js 20 trở lên, Python 3.11 trở lên và `uv`.

```bash
bash compiler/build-mac.sh
npm ci
npm run build
bash scripts/install-dev-mac.sh
```

Tắt hẳn Illustrator rồi mở lại. Gói `SCCTLM_Font.zip` đóng trên Windows không có trình xuất font cho macOS, nên máy Mac phải cài lần đầu từ mã nguồn.

### Cài từ gói `SCCTLM_Font.zip` (Windows)
1. Giải nén vào `%APPDATA%\Adobe\CEP\extensions\com.scctlm.font`.
2. Bật chế độ cho phép extension chưa ký, mỗi máy một lần. Chạy trong PowerShell:

```powershell
9..14 | ForEach-Object { New-Item "HKCU:\Software\Adobe\CSXS.$_" -Force | Out-Null; Set-ItemProperty "HKCU:\Software\Adobe\CSXS.$_" PlayerDebugMode '1' }
```

Chế độ này cho Illustrator chạy mọi extension chưa ký trên máy, chỉ bật khi bạn tin nguồn cài.

3. Khởi động lại Illustrator.

## Phần 3. Hướng dẫn sử dụng

### Bước 1. Tạo hoặc mở dự án
1. Bấm **Mới** để tạo font mới, hoặc **Mở** để mở thư mục dự án có sẵn.
2. Bấm **Lưu** và chọn một thư mục trống.

### Mở file .ai là mở luôn dự án

Khi bảng SCCTLM Font đang mở, đưa một file `.ai` trong `artboards` của dự án lên trước thì bảng tự mở dự án đó và chọn đúng master. Dự án đang mở được lưu lại (có sao lưu) trước khi chuyển. Font mới chưa lưu lần nào thì bảng không chuyển mà nhắc bạn bấm **Lưu**. Bảng đang đóng thì dự án được mở lúc bạn mở bảng.

### Bước 2. Vẽ chữ
1. Vào tab **Vẽ chữ**, chọn bộ ở cột trái: Latin cơ bản, Dấu Việt, Số & Dấu câu, Ký hiệu, Unicode tùy chỉnh.
2. Chọn master (ví dụ Light).
3. Bấm **Tạo / mở file** để tạo artboard cho cả bộ, hoặc bấm đúp vào một chữ.
4. Vẽ trên artboard. Tên artboard là tên chữ, đừng đổi.
5. Kéo đường advance trên artboard để chỉnh độ rộng chữ.
6. Nhấn **Ctrl+S** khi đang ở vùng vẽ. Chữ được cập nhật sau vài giây.

Tự đồng bộ chỉ chạy khi bảng SCCTLM Font đang mở và file thuộc master đang chọn. Nếu không thấy cập nhật, bấm **Đọc file**.

### Shape chồng nhau

Bạn có thể giữ các nét của một chữ thành nhiều shape rời, chồng lên nhau, để dễ chỉnh. Phần chồng được tô đen. Khi xuất OTF, các shape được gộp thành một đường viền; file `.ai` và dự án vẫn giữ chúng tách rời. Variable font giữ nguyên các shape chồng (vẫn hiện liền, đen).

Shape nằm **trọn** bên trong shape khác được hiểu là lỗ (ruột chữ). Chữ đã lấy vào từ trước mà chỗ chồng còn bị trắng: bấm **Đọc file và xem thử** để lấy lại.

### Bảng hẹp (dock bên trái)

Khi bảng hẹp, tab Vẽ chữ chuyển sang bố cục dọc: bộ chữ xếp thành hàng nút, lưới chữ ở giữa, các nút làm việc ghim ở đáy. Nút **Thêm** chứa các mục ít dùng. Muốn dùng Công cụ nâng cao thì kéo bảng rộng ra.

### Ký tự thay thế

Chuột phải vào một chữ đã vẽ > **Thêm ký tự thay thế**. Phần mềm chép chữ đó thành một ô mới (ví dụ `a.ss01`) để bạn vẽ kiểu khác. Các chữ cùng đuôi `.ss01` hợp thành Stylistic Set 1, nên bộ chữ hoa thứ hai bật được một lần cho cả bộ. Trong Illustrator: panel **OpenType** hoặc **Glyphs**.

### Biến đổi nét khi tạo master (đậm, mảnh, serif, nghiêng)

Tab **Master** > **Biến đổi khi nhân bản**, chỉnh số, xem trước, rồi bấm **Nhân bản Master**. Bản gốc giữ nguyên, số điểm không đổi.

- **Stem / Stroke:** độ dày nét dọc và nét ngang, đo sẵn từ chữ đang có.
- **Serif:** bật khi font có serif để chỉnh độ dài, độ dày. Phần tô đỏ là điểm phần mềm coi là serif.
- **Italic nhanh:** nút đổi thành **Tạo font nghiêng**, nghiêng mọi master thành một font mới chưa lưu. Góc từ -30 (nghiêng trái) đến 45 độ. Bấm **Lưu…** và chọn **thư mục mới**.
- **Phạm vi:** cả font, bộ chữ đang xem, hoặc chỉ chữ đang chọn.

Đây là bản nháp để sửa tiếp: nên soát lại nét chéo, nét cong và chỗ hẹp trong Illustrator.

### Bước 3. Đưa nét có sẵn vào font
Chọn nét trong Illustrator, rồi dùng **Gán từ AI** cho một chữ, hoặc **Gán hàng loạt** trong mục **Ít dùng** cho nhiều chữ theo thứ tự.

### Bước 4. Chữ tiếng Việt
1. Vẽ đủ chữ gốc và các dấu trong **Dấu Việt** > **Dấu rời**.
2. Trong tab **Vẽ chữ**, mở **Dấu Việt**, chọn một dấu, bấm **Tạo 134 chữ Tiếng Việt**.
3. Muốn sửa một dấu: chọn dấu, bấm **Mở trong Illustrator**, sửa, rồi **Đồng bộ dấu này sang chữ khác**. Sau đó chỉnh lại từng chữ nếu cần.
4. Dùng **Kiểm tra chữ còn thiếu** ở tab Vẽ chữ.

### Dấu chữ hoa

Ở màn hình **Dấu Việt**, mục **Dấu chữ hoa** (chữ thường và dấu rời không đổi):

- **Cỡ dấu**: kéo thanh 50–150%. Chỗ dấu tiếp xúc với chữ giữ nguyên khoảng cách.
- **4 nút mũi tên**: dời mọi dấu trên chữ hoa, mỗi lần 5 đơn vị (giữ Shift: 1 đơn vị). Dấu nặng chỉ dời khi bật **Dời cả dấu nặng**.
- Mặc định bỏ qua các chữ **Ơ, Ư** vì râu dính liền thân chữ. Bật **Chỉnh cả dấu thanh trên Ơ, Ư** để chỉnh dấu thanh của Ớ, Ứ…; râu luôn giữ nguyên.
- Xem trước rồi bấm **Áp dụng cho chữ hoa**. Phần mềm vẽ lại artboard, sau đó bạn vẫn chỉnh tay từng chữ được.

Số liệu tính so với hiện tại, nên áp dụng hai lần sẽ cộng dồn. Chỉ áp dụng cho master đang chọn. Dấu dính liền vào thân chữ thì không tách được và được giữ nguyên.

### Sửa chữ gốc, chữ có dấu đổi theo

Sửa một chữ gốc (ví dụ **e**) trong file `.ai` rồi lưu: các chữ có dấu của nó (é, ê, ế, ể…) tự đổi theo, nét dấu giữ nguyên, artboard của chúng được vẽ lại. Chữ nào có phần thân đã khác chữ gốc từ trước thì không tự nối được và được liệt kê trong cảnh báo; râu ơ, ư dính liền thân nên sửa **o**, **u** không kéo theo ơ, ư.

### Bước 5. Spacing và kerning
1. Vào tab **Kern**, gõ chuỗi chữ cần soi.
2. Bấm vào khe giữa hai chữ để chọn cặp rồi kéo chỉnh.
3. Bật **Chỉ kern** nếu không muốn đổi LSB/RSB.
4. Ctrl+Z, Ctrl+Y để hoàn tác, làm lại.

Thanh xem trước Variable tự theo master đang chọn. Khi kéo sang độ đậm khác, khung xem chỉ để xem; đưa thanh về đúng master thì mới kéo chỉnh được.

### Bước 6. Family và variable font
1. Vào tab **Master**, tạo master thứ hai (ví dụ Bold) rồi vẽ chữ cho master đó.
2. Xem **Tương thích điểm**. Mỗi chữ ở các master phải cùng số contour, cùng số điểm và cùng thứ tự.
3. Chữ thiếu thì dùng **Chép sang…** rồi sửa nét. Chữ lệch điểm thì bấm **Tự sửa lỗi điểm (Auto-Fix)**: nó sắp lại thứ tự nét, điểm bắt đầu và bỏ điểm thừa nằm trên cạnh thẳng, không làm đổi hình. Lỗi còn lại phải sửa tay.
4. Bấm **Kiểm tra lại** để đọc lại dự án. Bấm **Lưu** trước đó.

### Variable: phạm vi thanh kéo và kiểm tra khớp nét

- Thanh kéo của variable font (cả khi xem thử trong bảng) chỉ chạy từ master nhẹ nhất đến master nặng nhất, dù trục trong tab Master đặt rộng hơn.
- Khi có từ hai master, ô chữ chưa khớp có dấu **≠** màu vàng. Chọn ô đó để xem lệch ở nét nào, mỗi master bao nhiêu điểm. Lỗi tự sửa được thì có nút **Auto-Fix chữ này** ngay dưới đó, nút này cũng vẽ lại artboard của chữ ở master đang chọn (chỗ sửa chưa lưu trên artboard đó sẽ bị thay); nếu sau này sửa lại chữ trong `.ai` và nó báo lệch, bấm lại nút này.
- Đọc file `.ai` giữ nguyên thứ tự nét đã có của chữ, dù Illustrator xếp các nét theo kiểu khác (khi số nét không đổi).
- Sau khi lưu file `.ai` hoặc bấm **Đọc file**, dòng trạng thái báo ngay chữ vừa sửa **đã khớp ✓** hay **CHƯA khớp ✗**.

### Bước 7. Xuất font
Bấm **Xuất font**, chọn **OTF tĩnh**, family hoặc **Variable Font**, chạy kiểm tra trước rồi xuất. Khi đang thử, bật **Bản test nhanh (Dev)** để tránh Illustrator giữ font cũ.

### Phím tắt khi bảng extension đang được chọn

| Phím | Tác dụng |
|---|---|
| Delete | Xóa chữ đang chọn |
| Ctrl+S | Lưu dự án |
| Ctrl+R | Đọc file |
| Ctrl+Z / Ctrl+Y | Hoàn tác / làm lại ở tab Kern |

Trên macOS dùng phím **⌘** thay cho Ctrl, và phím **delete** để xóa chữ. Khi đang vẽ trên artboard, lưu file bằng ⌘S.

## Phần 4. Cập nhật và phát hành

### Người dùng
Đổi ngôn ngữ bằng nút **VI / EN** cạnh tên phần mềm (hiện mới dịch thanh đầu bảng và màn hình Vẽ chữ). Bấm nút **Cập nhật** cũng ở đó: phần mềm kiểm tra, tải và cài bản mới trong một lần bấm (nếu đang có chữ, nó hỏi lại trước khi tải lại bảng). Khi có bản mới, nút chuyển đỏ và ghi số bản. Nút này chỉ hoạt động khi kho phát hành là **công khai** và đã được khai báo trong bản cài.

### Người phát hành
1. Điền `"updateRepo": "chủ-kho/tên-kho"` trong `package.json`.
2. Chạy `pwsh -File scripts/make-release.ps1 -Version 0.3.1` (đổi số theo bản mới).
3. Tạo GitHub Release với tag `v0.3.1`, đính kèm `release/SCCTLM_Font.zip`.

## Phần 5. Sao lưu và xử lý lỗi
- Extension sao lưu vào thư mục `backups` trong dự án trước các thao tác lớn.
- Panel không đổi sau khi cập nhật: tắt hẳn Illustrator rồi mở lại.
- Không xuất được variable font: xem tab **Master**, sửa hết chữ không tương thích.
- Bảng biến mất khi Illustrator không còn mở tài liệu nào: mở lại từ **Window > Extensions > SCCTLM Font**.
- Không thấy nút **Mở, Lưu**: kéo bảng extension vào trong màn hình hoặc nới rộng bảng.
