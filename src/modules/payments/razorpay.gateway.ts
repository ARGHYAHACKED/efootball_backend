import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';
import Razorpay from 'razorpay';
import type { AppConfig } from '../../config/configuration.js';

export interface GatewayOrder {
  id: string;
  amount: number;
  currency: string;
  receipt: string;
}

function safeEqualHex(a: string, b: string) {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export function razorpayPaymentSignature(orderId: string, paymentId: string, secret: string) {
  return createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');
}

export function razorpayWebhookSignature(rawBody: Buffer | string, secret: string) {
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

/**
 * Thin wrapper around the Razorpay SDK. Card data never touches our servers:
 * checkout happens in Razorpay's hosted widget; we only see order/payment ids.
 */
@Injectable()
export class RazorpayGateway {
  private readonly logger = new Logger(RazorpayGateway.name);
  private client?: Razorpay;
  private readonly cfg: AppConfig['razorpay'];

  constructor(config: ConfigService) {
    this.cfg = config.getOrThrow<AppConfig>('app').razorpay;
    if (this.cfg.enabled) this.client = new Razorpay({ key_id: this.cfg.keyId!, key_secret: this.cfg.keySecret! });
  }

  get enabled() {
    return Boolean(this.client);
  }

  get keyId() {
    return this.cfg.keyId;
  }

  private require() {
    if (!this.client) throw new ServiceUnavailableException('Online payments are not configured yet. Please try again later.');
    return this.client;
  }

  async createOrder(amount: number, receipt: string, notes: Record<string, string>): Promise<GatewayOrder> {
    const order = await this.require().orders.create({ amount, currency: 'INR', receipt, notes });
    return { id: order.id, amount: Number(order.amount), currency: order.currency, receipt: order.receipt ?? receipt };
  }

  async refund(paymentId: string, amount: number, notes: Record<string, string>) {
    const res = await this.require().payments.refund(paymentId, { amount, notes });
    return { id: res.id, status: res.status };
  }

  verifyPaymentSignature(orderId: string, paymentId: string, signature: string): boolean {
    if (!this.cfg.keySecret) return false;
    return safeEqualHex(razorpayPaymentSignature(orderId, paymentId, this.cfg.keySecret), signature);
  }

  verifyWebhookSignature(rawBody: Buffer | undefined, signature: string | undefined): boolean {
    if (!this.cfg.webhookSecret || !rawBody || !signature) return false;
    return safeEqualHex(razorpayWebhookSignature(rawBody, this.cfg.webhookSecret), signature);
  }
}
