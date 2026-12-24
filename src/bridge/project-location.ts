// Where the project lives: native folder picker and the last saved/opened folder.

const LAST_PROJECT_KEY = 'scctlm.lastProject';

interface CepDialogGlobal {
  cep?: {
    fs: {
      showOpenDialogEx(
        allowMultiple: boolean,
        chooseDirectory: boolean,
        title: string,
        initialPath: string,
      ): { err: number; data: string[] };
    };
  };
  localStorage?: Storage;
}

const env = (): CepDialogGlobal => globalThis as unknown as CepDialogGlobal;

/** Native file dialog for an existing file. Returns null when the user cancels. */
export function pickFile(title: string, initialFolder: string): string | null {
  const fs = env().cep?.fs;
  if (!fs) throw new Error('Hộp thoại chọn tệp chỉ có khi mở panel trong Illustrator.');
  const result = fs.showOpenDialogEx(false, false, title, initialFolder);
  if (result.err !== 0) throw new Error(`Không mở được hộp thoại chọn tệp (mã ${result.err}).`);
  return result.data[0] ?? null;
}

/** Native folder dialog. Returns null when the user cancels. */
export function pickFolder(title: string, initialPath: string): string | null {
  const fs = env().cep?.fs;
  if (!fs) throw new Error('Hộp thoại chọn thư mục chỉ có khi mở panel trong Illustrator.');
  const result = fs.showOpenDialogEx(false, true, title, initialPath);
  if (result.err !== 0) throw new Error(`Không mở được hộp thoại chọn thư mục (mã ${result.err}).`);
  return result.data[0] ?? null;
}

export function lastProject(): string | null {
  return env().localStorage?.getItem(LAST_PROJECT_KEY) ?? null;
}

export function rememberProject(path: string): void {
  env().localStorage?.setItem(LAST_PROJECT_KEY, path);
}
