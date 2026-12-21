import { useState } from 'react';
import { extensionBaseDir } from '../bridge/cep-client';
import { installRelease, isNewer, latestRelease, type Release } from '../bridge/updater';

export function UpdateCard() {
  const [release, setRelease] = useState<Release | null>(null);
  const [message, setMessage] = useState('');
  const [working, setWorking] = useState(false);

  const step = async (action: () => Promise<void>) => {
    setWorking(true);
    try {
      await action();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setWorking(false);
    }
  };

  const check = () =>
    step(async () => {
      setRelease(null);
      if (!__UPDATE_REPO__) {
        setMessage('Chưa cấu hình kho GitHub để cập nhật (updateRepo trong package.json).');
        return;
      }
      setMessage('Đang kiểm tra…');
      const latest = await latestRelease(__UPDATE_REPO__);
      if (!isNewer(latest.version, __APP_VERSION__)) {
        setMessage('Bạn đang dùng bản mới nhất.');
        return;
      }
      setRelease(latest);
      setMessage(`Có bản ${latest.version}.`);
    });

  const install = (target: Release) =>
    step(async () => {
      setMessage('Đang tải và cài đặt, đừng đóng bảng…');
      await installRelease(target, extensionBaseDir());
      window.location.reload();
    });

  return (
    <section className="sc-card">
      <div className="sc-card-head">
        <h2 className="sc-card-title">Cập nhật phần mềm</h2>
        <span className="badge badge-muted">Bản {__APP_VERSION__}</span>
      </div>
      <div className="sc-stack sc-stack-md">
        {release ? (
          <button type="button" className="btn btn-primary" disabled={working} onClick={() => install(release)}>
            Cập nhật lên {release.version}
          </button>
        ) : (
          <button type="button" className="btn" disabled={working} onClick={check}>
            Kiểm tra cập nhật
          </button>
        )}
        {message && <p className="mm-note">{message}</p>}
      </div>
    </section>
  );
}
