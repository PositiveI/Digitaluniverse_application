// Mailer on SES v2 (AD-20): simple message with text and html part; images go along as inline
// attachments (Content-ID), so the mail shows the QR code without loading it from a URL.
import { SendEmailCommand, type SESv2Client } from '@aws-sdk/client-sesv2';
import type { Mailer, OutgoingMail } from './orders.ts';

export type SesClient = Pick<SESv2Client, 'send'>;

export interface SesMailerOptions {
  /** Sender, e.g. «Digital Universe <info@digitaluniverse.ch>»; also the reply address. */
  readonly from: string;
}

export function sendEmailInput(mail: OutgoingMail, options: SesMailerOptions) {
  const charset = 'UTF-8';
  return {
    FromEmailAddress: options.from,
    ReplyToAddresses: [options.from],
    Destination: { ToAddresses: [mail.to] },
    Content: {
      Simple: {
        Subject: { Data: mail.subject, Charset: charset },
        Body: { Text: { Data: mail.text, Charset: charset }, Html: { Data: mail.html, Charset: charset } },
        ...(mail.inlineImages?.length
          ? {
              Attachments: mail.inlineImages.map((image) => ({
                FileName: image.fileName,
                ContentType: image.contentType,
                ContentId: image.contentId,
                ContentDisposition: 'INLINE' as const,
                ContentTransferEncoding: 'BASE64' as const,
                RawContent: image.data,
              })),
            }
          : {}),
      },
    },
  };
}

export function sesMailer(client: SesClient, options: SesMailerOptions): Mailer {
  return {
    async send(mail) {
      const result = await client.send(new SendEmailCommand(sendEmailInput(mail, options)));
      return result.MessageId ? { messageId: result.MessageId } : {};
    },
  };
}
