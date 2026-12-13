import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import nodemailer, { type Transporter } from 'nodemailer';
import type { AppConfig } from '../../config/configuration.js';

/**
 * Sends transactional email over SMTP when EMAIL_* is configured.
 * Without SMTP config (development), the message is written to the server log
 * so verification/reset links can still be followed locally. Never in production.
 */
export interface MailResult {
  status: 'sent' | 'failed' | 'skipped';
  error?: string;
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private transporter?: Transporter;
  private readonly cfg: AppConfig;

  constructor(config: ConfigService) {
    this.cfg = config.getOrThrow<AppConfig>('app');
    const e = this.cfg.email;
    if (e.enabled) {
      this.transporter = nodemailer.createTransport({
        host: e.host,
        port: e.port,
        secure: e.port === 465,
        auth: { user: e.user, pass: e.password },
      });
    }
  }

  get enabled() {
    return Boolean(this.transporter);
  }

  /** Never throws. Returns what happened so callers can record delivery status. */
  async send(to: string, subject: string, text: string, html?: string): Promise<MailResult> {
    if (!this.transporter) {
      if (this.cfg.isProduction) {
        this.logger.error(`Email not configured; dropped "${subject}" to ${to}`);
      } else {
        this.logger.warn(`[DEV EMAIL - SMTP not configured]\nTo: ${to}\nSubject: ${subject}\n${text}`);
      }
      return { status: 'skipped', error: 'SMTP is not configured (EMAIL_* variables are not set)' };
    }
    try {
      await this.transporter.sendMail({ from: this.cfg.email.from, to, subject, text, html: html ?? wrap(subject, text) });
      return { status: 'sent' };
    } catch (err) {
      const message = (err as Error).message ?? String(err);
      this.logger.error(`Failed to send "${subject}" to ${to}: ${message}`);
      return { status: 'failed', error: message.slice(0, 500) };
    }
  }
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function wrap(title: string, body: string) {
  const linked = escapeHtml(body).replace(/(https?:\/\/[^\s]+)/g, '<a href="$1" style="color:#22e07a">$1</a>');
  return `<div style="background:#0b0d0c;padding:32px;font-family:Arial,sans-serif;color:#e8ece9">
  <div style="max-width:520px;margin:auto;background:#141816;border:1px solid #232a26;border-radius:12px;padding:28px">
  <div style="font-weight:800;letter-spacing:1px;color:#22e07a;margin-bottom:16px">KICKOFF ARENA</div>
  <h2 style="margin:0 0 12px;color:#fff">${escapeHtml(title)}</h2>
  <p style="line-height:1.6;white-space:pre-line;color:#b9c2bd">${linked}</p></div></div>`;
}
