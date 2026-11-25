import { CancellationReason } from '../../generated/prisma';

export const CANCELLATION_REASON_LABELS: Record<CancellationReason, string> = {
  [CancellationReason.FOUND_BETTER_PRICE]: 'Tìm được giá tốt hơn',
  [CancellationReason.WRONG_SHIPPING_ADDRESS]: 'Đặt sai địa chỉ nhận hàng',
  [CancellationReason.CHANGE_ITEM_OR_SIZE]:
    'Muốn đổi sản phẩm, size hoặc màu sắc',
  [CancellationReason.CHANGED_MIND]: 'Đổi ý, không còn nhu cầu mua',
  [CancellationReason.LONG_DELIVERY_TIME]:
    'Thời gian giao hàng dự kiến quá lâu',
  [CancellationReason.OTHER]: 'Lý do khác',
};
