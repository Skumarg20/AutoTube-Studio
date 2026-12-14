// Sending email (password reset links). Settings in config/.env:
//   SMTP_HOST, SMTP_PORT (465 = TLS, 587 = STARTTLS), SMTP_USER, SMTP_PASS, SMTP_FROM ("AutoTube Studio <studio@example.com>")
// Gmail: SMTP_HOST=smtp.gmail.com, SMTP_PORT=465, SMTP_USER=<the Gmail>, SMTP_PASS=<a Google "app password", not the Gmail password>
import nodemailer from 'nodemailer';

export const mailReady = () => !!(process.env.SMTP_HOST && process.env.SMTP_FROM);
let tr = null, key = '';
function transport() {
  const k = [process.env.SMTP_HOST, process.env.SMTP_PORT, process.env.SMTP_USER].join('|');
  if (!tr || k !== key) {
    const port = +process.env.SMTP_PORT || 587;
    tr = nodemailer.createTransport({
      host: process.env.SMTP_HOST, port, secure: port === 465,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS || '' } : undefined,
      connectionTimeout: 15e3, greetingTimeout: 15e3, socketTimeout: 30e3,
      // a local test server (tools) may have no certificate; a real host always needs a valid one
      tls: process.env.SMTP_INSECURE_TEST === '1' ? { rejectUnauthorized: false } : undefined,
      ignoreTLS: process.env.SMTP_INSECURE_TEST === '1',
      disableFileAccess: true, disableUrlAccess: true,
    });
    key = k;
  }
  return tr;
}
// plain text + simple HTML; `to` is one address
export async function send({ to, subject, text, html }) {
  if (!mailReady()) throw new Error('email is not set up (SMTP_HOST / SMTP_FROM in config/.env)');
  return transport().sendMail({ from: process.env.SMTP_FROM, to, subject, text, html });
}
