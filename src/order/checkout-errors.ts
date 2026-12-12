import {
  BadRequestException,
  ConflictException,
  HttpStatus,
} from '@nestjs/common';

/**
 * Mã lỗi nghiệp vụ của checkout (POST /orders/checkout và POST /orders).
 *
 * Body lỗi: { statusCode, code, message, error, cartItemIds }, cùng dạng lỗi Auth
 * (auth/auth-errors.ts), để frontend phân biệt lỗi mà không phải so chuỗi thông điệp.
 * Dùng exception có sẵn của Nest với body là object, nên đi qua exception filter mặc định
 * như mọi lỗi khác; không thêm filter riêng.
 *
 * `cartItemIds` chỉ chứa mã dòng của chính người gọi: lấy từ giỏ của họ hoặc từ chính request
 * của họ, không bao giờ từ giỏ người khác.
 */
export const CHECKOUT_ERROR = {
  CART_EMPTY: 'CART_EMPTY',
  CART_ITEMS_CHANGED: 'CART_ITEMS_CHANGED',
  CART_ITEM_UNAVAILABLE: 'CART_ITEM_UNAVAILABLE',
  OUT_OF_STOCK: 'OUT_OF_STOCK',
} as const;

export type CheckoutErrorCode =
  (typeof CHECKOUT_ERROR)[keyof typeof CHECKOUT_ERROR];

export interface CheckoutErrorBody {
  statusCode: number;
  code: CheckoutErrorCode;
  message: string;
  error: string;
  cartItemIds: string[];
}

function errorBody(
  statusCode: HttpStatus,
  error: string,
  code: CheckoutErrorCode,
  message: string,
  cartItemIds: string[],
): CheckoutErrorBody {
  return { statusCode, code, message, error, cartItemIds: [...cartItemIds] };
}

/** 400 — giữ status và thông điệp của contract cũ, chỉ thêm `code`. */
export function cartEmptyError(): BadRequestException {
  return new BadRequestException(
    errorBody(
      HttpStatus.BAD_REQUEST,
      'Bad Request',
      CHECKOUT_ERROR.CART_EMPTY,
      'Giỏ hàng của bạn đang trống, không thể đặt hàng',
      [],
    ),
  );
}

/**
 * 409 — dòng được yêu cầu không có trong giỏ của người gọi (đã xóa, đã đặt ở tab khác, hoặc
 * thuộc giỏ người khác: cùng một phản hồi), hoặc dòng vừa đổi biến thể/số lượng trong lúc đặt.
 */
export function cartItemsChangedError(
  cartItemIds: string[],
): ConflictException {
  return new ConflictException(
    errorBody(
      HttpStatus.CONFLICT,
      'Conflict',
      CHECKOUT_ERROR.CART_ITEMS_CHANGED,
      'Một số sản phẩm đã chọn không còn trong giỏ hàng hoặc vừa thay đổi. Vui lòng tải lại giỏ hàng.',
      cartItemIds,
    ),
  );
}

/** 409 — biến thể, sản phẩm hoặc shop không còn ACTIVE. */
export function cartItemUnavailableError(
  lines: Array<{ id: string; productName: string }>,
): ConflictException {
  const message =
    lines.length === 1
      ? `Sản phẩm "${lines[0].productName}" hiện không còn bán`
      : `${lines.length} sản phẩm đã chọn hiện không còn bán`;
  return new ConflictException(
    errorBody(
      HttpStatus.CONFLICT,
      'Conflict',
      CHECKOUT_ERROR.CART_ITEM_UNAVAILABLE,
      message,
      lines.map((line) => line.id),
    ),
  );
}

/** 400 — giữ status và thông điệp cũ (nơi gọi truyền thông điệp), chỉ thêm `code`. */
export function outOfStockError(
  message: string,
  cartItemIds: string[],
): BadRequestException {
  return new BadRequestException(
    errorBody(
      HttpStatus.BAD_REQUEST,
      'Bad Request',
      CHECKOUT_ERROR.OUT_OF_STOCK,
      message,
      cartItemIds,
    ),
  );
}
