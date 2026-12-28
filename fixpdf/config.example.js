/**
 * FixPDF Optional Google Drive Picker Configuration
 *
 * To enable in-app Google Drive import:
 * 1. Create a Google Cloud project and enable "Google Drive API" and "Google Picker API".
 * 2. Create an OAuth 2.0 Web Client ID (add your localhost/production domain to Authorized JavaScript Origins).
 * 3. Create an API Key restricted to your domain and the Drive/Picker APIs.
 * 4. Copy this file to `config.js` and fill in the values below.
 *
 * Note: Your files still stay local in your browser after download — nothing is sent to any FixPDF server.
 */
window.FIXPDF_CONFIG = {
  googleDrive: {
    clientId: '', // e.g. '1234567890-abc.apps.googleusercontent.com'
    apiKey: '',   // e.g. 'AIzaSy...'
    appId: ''     // e.g. '1234567890' (Google Cloud Project Number)
  }
};
