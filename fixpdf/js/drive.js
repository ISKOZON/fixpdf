// Optional Google Drive Picker integration
// Reads credentials from window.FIXPDF_CONFIG.googleDrive (configured via config.js).
// Falls back cleanly when unconfigured so v1 stays frictionless without API keys.

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';

function getDriveConfig() {
  const cfg = window.FIXPDF_CONFIG?.googleDrive;
  if (!cfg || !cfg.clientId || !cfg.apiKey) return null;
  return cfg;
}

export function isDriveConfigured() {
  return Boolean(getDriveConfig());
}

function loadScriptOnce(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) {
      resolve();
      return;
    }
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(s);
  });
}

export async function pickPdfFromGoogleDrive() {
  const cfg = getDriveConfig();
  if (!cfg) {
    return { configured: false, file: null };
  }

  await Promise.all([
    loadScriptOnce('https://apis.google.com/js/api.js'),
    loadScriptOnce('https://accounts.google.com/gsi/client')
  ]);

  await new Promise((resolve) => window.gapi.load('picker', { callback: resolve }));

  const accessToken = await new Promise((resolve, reject) => {
    const tokenClient = window.google.accounts.oauth2.initTokenClient({
      client_id: cfg.clientId,
      scope: DRIVE_SCOPE,
      callback: (resp) => {
        if (resp?.error) reject(new Error(resp.error));
        else resolve(resp.access_token);
      }
    });
    tokenClient.requestAccessToken({ prompt: '' });
  });

  const picked = await new Promise((resolve) => {
    const view = new window.google.picker.DocsView(window.google.picker.ViewId.DOCS)
      .setMimeTypes('application/pdf')
      .setIncludeFolders(false);

    const builder = new window.google.picker.PickerBuilder()
      .addView(view)
      .setOAuthToken(accessToken)
      .setDeveloperKey(cfg.apiKey)
      .setTitle('Select a PDF from Google Drive')
      .setCallback((data) => {
        if (data.action === window.google.picker.Action.PICKED) {
          resolve(data.docs[0]);
        } else if (data.action === window.google.picker.Action.CANCEL) {
          resolve(null);
        }
      });

    if (cfg.appId) builder.setAppId(cfg.appId);
    builder.build().setVisible(true);
  });

  if (!picked) return { configured: true, file: null };

  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${picked.id}?alt=media`, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  if (!res.ok) throw new Error('Could not download the selected file from Google Drive.');
  const blob = await res.blob();
  const file = new File([blob], picked.name || 'drive-document.pdf', { type: 'application/pdf' });
  return { configured: true, file };
}
