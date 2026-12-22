// Interface language. The Vietnamese text in the source is the key; a string with no English
// entry simply stays Vietnamese. {0}, {1}… stand for values.

export type Lang = 'vi' | 'en';

const EN: Record<string, string> = {
  // Top bar
  'Vẽ chữ': 'Draw',
  'Dự án': 'Project',
  'Mới': 'New',
  'Mở': 'Open',
  'Lưu': 'Save',
  'Xuất font': 'Export font',
  'Ngoài Illustrator': 'Outside Illustrator',
  'Đã lưu dự án tại': 'Project saved in',
  'Chưa lưu dự án': 'Project not saved',
  'Bấm Lưu trước khi tắt Illustrator.': 'Press Save before closing Illustrator.',
  'Đọc file': 'Read file',
  'Mở thư mục': 'Open folder',
  'Cập nhật': 'Update',
  'Cập nhật {0}': 'Update {0}',
  'Đang cập nhật…': 'Updating…',
  'Đang dùng bản {0}': 'Version {0}',
  'Đang kiểm tra bản mới…': 'Checking for a new version…',
  'Bạn đang dùng bản mới nhất ({0}).': 'You have the latest version ({0}).',
  'Chưa cập nhật. Đang dùng bản {0}.': 'Not updated. You are on {0}.',
  'Đang tải và cài bản {0}, đừng đóng bảng…': 'Downloading and installing {0}, keep the panel open…',
  'Cập nhật chưa được: {0}': 'Update failed: {0}',
  'Cập nhật lên bản {0}? Bảng sẽ tải lại, phần chưa bấm Lưu… sẽ mất.':
    'Update to {0}? The panel reloads and unsaved work is lost.',
  'Đồng ý': 'OK',
  'Hủy': 'Cancel',
  // Character sets
  'Bộ chữ': 'Character sets',
  'Latin cơ bản': 'Basic Latin',
  'Dấu Việt': 'Vietnamese',
  'Tất cả (134)': 'All (134)',
  'Dấu rời': 'Loose marks',
  'Sắc': 'Acute',
  'Huyền': 'Grave',
  'Hỏi': 'Hook above',
  'Ngã': 'Tilde',
  'Nặng': 'Dot below',
  'Mũ (â ê ô)': 'Circumflex (â ê ô)',
  'Trăng (ă)': 'Breve (ă)',
  'Móc (ơ ư)': 'Horn (ơ ư)',
  'Số & Dấu câu': 'Digits & punctuation',
  'Ký hiệu': 'Symbols',
  'Unicode tùy chỉnh': 'Custom Unicode',
  // Drawing screen
  '{0} / {1} hoàn tất': '{0} / {1} done',
  '{0} hiện · {1}/{2} xong': '{0} shown · {1}/{2} done',
  'Tìm ký tự, tên glyph hoặc U+1EA5': 'Search character, glyph name or U+1EA5',
  'Cỡ ô': 'Cell size',
  'Cỡ xem': 'Preview',
  'Ký tự': 'Character',
  'Tên glyph': 'Glyph name',
  'Thêm ô tùy chỉnh': 'Add custom cell',
  'Không có ký tự khớp bộ lọc.': 'No character matches the filter.',
  'Trống': 'Empty',
  'Trực tiếp': 'Drawn',
  'Thành phần': 'Composed',
  'Ghi đè': 'Overridden',
  'thay thế': 'alternate',
  'nội bộ': 'internal',
  'ký tự thay thế': 'alternate',
  'dấu nội bộ': 'internal mark',
  'Chọn một chữ để xem': 'Select a character',
  'Chọn 1 ô ký tự để gán nét từ AI, gửi sang Illustrator hoặc chỉnh anchor.':
    'Select a cell to assign artwork, send it to Illustrator or edit anchors.',
  'Gán từ AI': 'Assign from AI',
  'Gửi sang AI': 'Send to AI',
  'Tách': 'Decompose',
  'Mở trong Illustrator': 'Open in Illustrator',
  'File .ai của bộ chữ': 'Set .ai file',
  'Tạo / mở file ({0} chữ)': 'Create / open file ({0})',
  'Đọc file và xem thử': 'Read files and preview',
  'Đọc file đang mở': 'Read open file',
  'Kiểm tra': 'Check',
  'Kiểm tra chữ còn thiếu': 'Find missing characters',
  'Canh khoảng cách tự động…': 'Auto spacing…',
  'Ít dùng': 'Rarely used',
  'Thêm': 'More',
  'Thu gọn': 'Less',
  'Mở artboard': 'Open artboard',
  'Thêm ký tự thay thế': 'Add alternate',
  'Xóa glyph': 'Delete glyph',
};

const KEY = 'scctlm.lang';
const stored = (): Lang => {
  try {
    return localStorage.getItem(KEY) === 'en' ? 'en' : 'vi';
  } catch {
    return 'vi';
  }
};

let current: Lang = stored();

export const getLang = (): Lang => current;

export function setLang(lang: Lang): void {
  current = lang;
  try {
    localStorage.setItem(KEY, lang);
  } catch {
    // The choice then lasts only until the panel closes.
  }
}

export function tr(text: string, ...values: (string | number)[]): string {
  const out = current === 'en' ? (EN[text] ?? text) : text;
  return values.length ? out.replace(/\{(\d)\}/g, (all, i: string) => String(values[Number(i)] ?? all)) : out;
}
