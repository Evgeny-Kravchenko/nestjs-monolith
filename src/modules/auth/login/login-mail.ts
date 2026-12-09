import { OutgoingMail } from '@/core/mail/mail.types';

const SUBJECT = 'Confirm your sign-in';
const VALIDITY = '10 minutes';

export function buildLoginOtpMail(to: string, code: string): OutgoingMail {
  return {
    to,
    subject: SUBJECT,
    text: `Your sign-in code is ${code}. It is valid for ${VALIDITY}.`,
    html: `<p>Your sign-in code is <strong>${code}</strong>. It is valid for ${VALIDITY}.</p>`,
  };
}

export function buildLoginMagicLinkMail(
  to: string,
  link: string,
): OutgoingMail {
  return {
    to,
    subject: SUBJECT,
    text: `Confirm your sign-in by opening this link: ${link}\nIt is valid for ${VALIDITY}.`,
    html: `<p><a href="${escapeHtml(link)}">Confirm your sign-in</a>. The link is valid for ${VALIDITY}.</p>`,
  };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}
