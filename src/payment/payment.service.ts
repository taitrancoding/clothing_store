import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { PaymentMethod, PaymentStatus } from '../../generated/prisma';

@Injectable()
export class PaymentService {
  constructor(private readonly prisma: PrismaService) {}

  // Khởi tạo thanh toán và sinh mã QR cho đơn hàng
  async createPayment(orderId: string, method: PaymentMethod) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
    });

    if (!order) {
      throw new NotFoundException('Không tìm thấy đơn hàng');
    }

    // Kiểm tra xem đơn hàng đã có bản ghi payment chưa, nếu có thì trả về luôn, chưa thì tạo mới
    let payment = await this.prisma.payment.findUnique({
      where: { orderId },
    });

    const transferContent = `TTDH ${order.id.substring(0, 8).toUpperCase()}`;

    // Cấu hình thông tin tài khoản nhận tiền của Sàn (Ví dụ mẫu: Techcombank / MBBank)
    // Bạn có thể thay thế bằng thông tin thực tế của mình
    const bankId = 'MB'; // Mã ngân hàng (ví dụ: VCB, Techcombank, MB...)
    const accountNumber = '0123456789'; // Số tài khoản nhận tiền của sàn
    const accountName = 'CONG TY ECOMMERCE';
    // Link VietQR chuẩn công khai
    const qrCodeUrl = `https://img.vietqr.io/image/${bankId}-${accountNumber}-compact2.png?amount=${order.totalPrice}&addInfo=${encodeURIComponent(transferContent)}&accountName=${encodeURIComponent(accountName)}`;

    if (!payment) {
      payment = await this.prisma.payment.create({
        data: {
          orderId,
          amount: order.totalPrice,
          method,
          status: PaymentStatus.PENDING,
          qrCodeUrl,
        },
      });
    }

    return {
      message: 'Khởi tạo thông tin thanh toán thành công',
      data: {
        paymentId: payment.id,
        orderId: order.id,
        amount: order.totalPrice,
        transferContent,
        qrCodeUrl,
        bankInfo: {
          bankId,
          accountNumber,
          accountName,
        },
      },
    };
  }

  // Giả lập webhook hoặc API admin xác nhận đã nhận được tiền chuyển khoản
  async confirmPayment(orderId: string, transactionNo: string) {
    return await this.prisma.$transaction(async (tx) => {
      const payment = await tx.payment.findUnique({
        where: { orderId },
      });

      if (!payment) {
        throw new NotFoundException(
          'Không tìm thấy giao dịch thanh toán cho đơn hàng này',
        );
      }

      // 1. Cập nhật trạng thái payment thành SUCCESS
      const updatedPayment = await tx.payment.update({
        where: { orderId },
        data: {
          status: PaymentStatus.SUCCESS,
          transactionNo,
        },
      });

      // 2. Cập nhật trạng thái đơn hàng thành PROCESSING (Đã thanh toán, chuẩn bị hàng)
      await tx.order.update({
        where: { id: orderId },
        data: {
          status: 'PROCESSING', // Hoặc 'PAID' tùy vào enum OrderStatus của bạn
        },
      });

      return {
        message:
          'Xác nhận thanh toán thành công, đơn hàng chuyển sang trạng thái chuẩn bị hàng',
        data: updatedPayment,
      };
    });
  }
}
