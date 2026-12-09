import { buildLoginMagicLinkMail, buildLoginOtpMail } from './login-mail';

describe('login mail', () => {
  describe('buildLoginOtpMail', () => {
    const to = 'user@example.com';
    const code = '000042';
    const mail = buildLoginOtpMail(to, code);

    it('should address the recipient with the sign-in subject', () => {
      expect(mail.to).toBe(to);
      expect(mail.subject).toBe('Confirm your sign-in');
    });

    it.each(['text', 'html'] as const)(
      'should contain the code with its leading zeros and the validity in %s',
      (part) => {
        expect(mail[part]).toContain(code);
        expect(mail[part]).toContain('10 minutes');
      },
    );

    it('should contain no attempt id', () => {
      const uuid =
        /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

      for (const part of [mail.subject, mail.text, mail.html]) {
        expect(part).not.toMatch(uuid);
        expect(part.toLowerCase()).not.toContain('attempt');
      }
    });
  });

  describe('buildLoginMagicLinkMail', () => {
    const to = 'user@example.com';
    const token = '6f1c2a9e-3b7d-4c5e-9f80-1a2b3c4d5e6f.abc_DEF-123';
    const link = `https://app.example.com/login/confirm?source=mail&x=1#token=${token}`;
    const mail = buildLoginMagicLinkMail(to, link);

    it('should address the recipient with the sign-in subject', () => {
      expect(mail.to).toBe(to);
      expect(mail.subject).toBe('Confirm your sign-in');
    });

    it('should contain the link and the validity in the text', () => {
      expect(mail.text).toContain(link);
      expect(mail.text).toContain('10 minutes');
    });

    it('should link to the HTML-escaped URL in the html', () => {
      expect(mail.html).toContain(
        `href="https://app.example.com/login/confirm?source=mail&amp;x=1#token=${token}"`,
      );
      expect(mail.html).toContain('10 minutes');
    });

    it('should carry the token only inside the link', () => {
      expect(mail.subject).not.toContain(token);
      expect(mail.text.split(token)).toHaveLength(2);
      expect(mail.html.split(token)).toHaveLength(2);
      expect(mail.text.replace(link, '')).not.toContain(token);
    });
  });
});
