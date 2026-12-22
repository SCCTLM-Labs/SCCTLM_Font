import { useEffect, useState } from 'react';
import { extensionBaseDir } from '../bridge/cep-client';
import { getCepNode } from '../bridge/node-fs';
import { tr } from './i18n';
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

/** One click: checks GitHub and installs the newer release. Turns red when one is waiting. */
export function UpdateButton(props: {
  /** Asked before installing, because the panel reloads. */
  confirm(version: string): Promise<boolean>;
  report(kind: 'info' | 'error', message: string): void;
}) {
  const [release, setRelease] = useState<Release | null>(null);
  const [working, setWorking] = useState(false);

  useEffect(() => {
    if (!__UPDATE_REPO__ || !getCepNode()) return;
    let cancelled = false;
    latestRelease(__UPDATE_REPO__)
      .then((latest) => {
        if (!cancelled && isNewer(latest.version, __APP_VERSION__)) setRelease(latest);
      })
      // Offline or no release yet: stay quiet until the button is pressed.
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const update = async () => {
    setWorking(true);
    try {
      props.report('info', tr('Đang kiểm tra bản mới…'));
      const latest = await latestRelease(__UPDATE_REPO__);
      if (!isNewer(latest.version, __APP_VERSION__)) {
        setRelease(null);
        props.report('info', tr('Bạn đang dùng bản mới nhất ({0}).', __APP_VERSION__));
        return;
      }
      setRelease(latest);
      if (!(await props.confirm(latest.version))) {
        props.report('info', tr('Chưa cập nhật. Đang dùng bản {0}.', __APP_VERSION__));
        return;
      }
      props.report('info', tr('Đang tải và cài bản {0}, đừng đóng bảng…', latest.version));
      await installRelease(latest, extensionBaseDir());
      window.location.reload();
    } catch (error) {
      props.report('error', tr('Cập nhật chưa được: {0}', error instanceof Error ? error.message : String(error)));
    } finally {
      setWorking(false);
    }
  };

  return (
    <button
      type="button"
      className={release ? 'btn btn-primary' : 'btn'}
      disabled={working}
      onClick={update}
      title={tr('Đang dùng bản {0}', __APP_VERSION__)}
    >
      {working ? tr('Đang cập nhật…') : release ? tr('Cập nhật {0}', release.version) : tr('Cập nhật')}
    </button>
  );
}
