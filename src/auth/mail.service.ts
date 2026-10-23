import { Injectable, Logger } from '@nestjs/common';
import { AuthOtpPurpose } from '../../generated/prisma';
import { OTP_TTL_SECONDS } from './auth.constants';
import { Resend } from 'resend';

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private resend: Resend;

  constructor() {
    const apiKey = process.env.RESEND_API_KEY;
    if (apiKey) {
      this.resend = new Resend(apiKey);
    }
  }
  async sendOtpEmail(
    to: string,
    purpose: AuthOtpPurpose,
    code: string,
  ): Promise<void> {
    const minutes = Math.floor(OTP_TTL_SECONDS / 60);
    const subject =
      purpose === AuthOtpPurpose.VERIFY_EMAIL
        ? 'Verify your Clothing Store email'
        : 'Reset your Clothing Store password';
    const action =
      purpose === AuthOtpPurpose.VERIFY_EMAIL
        ? 'verify your email'
        : 'reset your password';
    const text = `Your Clothing Store code to ${action} is ${code}. It expires in ${minutes} minutes. If you did not request this, ignore the email.`;

    if (!this.resend) {
      this.logger.warn(
        `RESEND_API_KEY is not set: OTP email to ${to} was not sent (${purpose}).`,
      );
      return;
    }
    try {
      await this.resend.emails.send({
        // dùng domain free
        from: process.env.MAIL_FROM ?? 'Clothing Store <onboarding@resend.dev>',
        to: [to],
        subject: subject,
        text: text,
      });

      this.logger.log(`OTP email successfully sent to ${to} vai Resend.`);
    } catch (error) {
      this.logger.error(`Failed to send email to ${to}: `, error);
      throw error;
    }
  }
}
