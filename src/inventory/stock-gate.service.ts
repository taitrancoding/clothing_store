import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';

/**
 * StockGateService — "cổng chặn sớm" tồn kho trên Redis.
 *
 * Nguyên tắc:
 *   - PostgreSQL (bảng inventories) là nguồn dữ liệu DUY NHẤT đúng về tồn kho.
 *     Việc chống bán vượt (overselling) do câu UPDATE có điều kiện trong
 *     transaction đặt hàng đảm bảo, KHÔNG phải do Redis.
 *   - Redis chỉ là bộ đếm tạm để từ chối sớm khi rõ ràng đã hết hàng, giúp
 *     không phải mở transaction cho những request chắc chắn thất bại.
 *   - Vì Redis có thể lệch so với DB (key cũ, nhập kho trực tiếp trong DB,
 *     server sập giữa chừng...), Redis KHÔNG BAO GIỜ được tự mình kết luận
 *     "hết hàng": trước khi từ chối, phải đối chiếu lại với DB.
 *
 * Sai lệch theo hướng nào thì hậu quả ra sao:
 *   - Redis THẤP hơn DB → khách bị báo hết hàng oan. Đây là lỗi nghiệp vụ,
 *     nên được tự sửa bằng bước đối chiếu DB trong reserve().
 *   - Redis CAO hơn DB  → request lọt qua cổng, nhưng UPDATE có điều kiện ở DB
 *     vẫn chặn. Không sai dữ liệu, chỉ tốn một transaction; OrderService gọi
 *     invalidate() để lần sau nạp lại số đúng.
 */

/** Key hết hạn sau 1 giờ để dữ liệu lệch (nếu có) không tồn tại mãi. */
export const STOCK_KEY_TTL_SECONDS = 60 * 60;

/**
 * Mỗi biến thể chỉ được đối chiếu lại với DB tối đa 1 lần trong khoảng này
 * khi Redis báo thiếu hàng. Nếu không giới hạn, lúc flash sale mọi request bị
 * từ chối đều ghi đè bộ đếm bằng số trong DB (chưa trừ các đơn đang xử lý dở)
 * và cổng chặn mất tác dụng đúng lúc cần nhất.
 * Đánh đổi: sau khi nhập thêm hàng, khách có thể vẫn thấy "hết hàng" tối đa
 * chừng này giây.
 */
export const RESYNC_COOLDOWN_SECONDS = 2;

/** Giá trị trả về của RESERVE_SCRIPT khi không trừ được. */
const KEY_MISSING = -2;
const INSUFFICIENT = -1;

/**
 * Kiểm tra và trừ trong MỘT bước nguyên tử (Redis chạy script tuần tự).
 * Không dùng DECRBY rồi INCRBY bù lại: cách đó làm bộ đếm tạm thời âm, khiến
 * request khác đến đúng lúc đó bị từ chối oan, và để lại key = 0 khi key
 * chưa tồn tại (nguyên nhân lỗi "hết hàng" dù DB còn hàng).
 *
 * Trả về: số còn lại (>= 0) nếu trừ được, -1 nếu không đủ, -2 nếu chưa có key.
 */
export const RESERVE_SCRIPT = `
local current = redis.call('GET', KEYS[1])
if current == false then
  return -2
end
local stock = tonumber(current)
if stock == nil then
  redis.call('DEL', KEYS[1])
  return -2
end
local quantity = tonumber(ARGV[1])
if stock < quantity then
  return -1
end
return redis.call('DECRBY', KEYS[1], quantity)
`;

/**
 * Trả lại số đã giữ. Chỉ cộng khi key còn tồn tại: nếu key đã hết hạn hoặc bị
 * xóa thì lần đọc sau sẽ nạp lại từ DB, cộng vào lúc này chỉ tạo ra số sai.
 */
export const RELEASE_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 1 then
  return redis.call('INCRBY', KEYS[1], ARGV[1])
end
return -2
`;

export function stockKey(variantId: string): string {
  return `product:stock:${variantId}`;
}

export function resyncMarkerKey(variantId: string): string {
  return `product:stock-resync:${variantId}`;
}

@Injectable()
export class StockGateService {
  private readonly logger = new Logger(StockGateService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
  ) {}

  /**
   * Giữ tạm `quantity` đơn vị của một biến thể trên Redis.
   *
   * @returns true  nếu giữ được (được phép đi tiếp vào transaction DB);
   *          false nếu hết hàng — kết luận này đã được đối chiếu với DB
   *          (hoặc vừa được đối chiếu trong RESYNC_COOLDOWN_SECONDS gần đây).
   * @throws  khi Redis hoặc DB lỗi. Bên gọi quyết định xử lý thế nào.
   */
  async reserve(variantId: string, quantity: number): Promise<boolean> {
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new Error(`Số lượng giữ hàng không hợp lệ: ${quantity}`);
    }

    const redis = this.redisService.getClient();
    const key = stockKey(variantId);

    const firstTry = await this.tryReserve(key, quantity);
    if (firstTry >= 0) {
      return true;
    }

    if (firstTry === INSUFFICIENT) {
      // Redis nói thiếu hàng. Chỉ một request trong mỗi khoảng cooldown được
      // đối chiếu lại với DB; các request còn lại bị từ chối ngay.
      const mayResync = await redis.set(
        resyncMarkerKey(variantId),
        '1',
        'EX',
        RESYNC_COOLDOWN_SECONDS,
        'NX',
      );
      if (mayResync !== 'OK') {
        return false;
      }
    }

    const dbStock = await this.readDbStock(variantId);

    if (firstTry === KEY_MISSING) {
      // NX: nếu request khác vừa nạp key thì giữ nguyên, không ghi đè số đã
      // bị trừ của request đó.
      await redis.set(key, dbStock, 'EX', STOCK_KEY_TTL_SECONDS, 'NX');
    } else {
      // Key đang lệch so với DB → ghi đè bằng số trong DB.
      await redis.set(key, dbStock, 'EX', STOCK_KEY_TTL_SECONDS);
    }

    const secondTry = await this.tryReserve(key, quantity);
    return secondTry >= 0;
  }

  /**
   * Trả lại số đã giữ khi đơn không được tạo. Không bao giờ ném lỗi: đây là
   * bước dọn dẹp, không được che mất lỗi gốc của bên gọi. Nếu Redis lỗi,
   * bộ đếm sẽ thấp hơn thực tế và được reserve() tự sửa khi đối chiếu DB.
   */
  async release(variantId: string, quantity: number): Promise<void> {
    try {
      await this.redisService
        .getClient()
        .eval(RELEASE_SCRIPT, 1, stockKey(variantId), quantity);
    } catch (error) {
      this.logger.warn(
        `Không trả lại được ${quantity} đơn vị cho biến thể ${variantId} trên Redis: ${describeError(error)}`,
      );
    }
  }

  /**
   * Xóa bộ đếm của một biến thể để lần sau nạp lại từ DB. Gọi khi biết Redis
   * đang sai (DB từ chối dù Redis cho qua) hoặc sau khi tồn kho trong DB bị
   * thay đổi ngoài luồng đặt hàng (nhập kho, điều chỉnh kho). Không ném lỗi.
   */
  async invalidate(variantId: string): Promise<void> {
    try {
      await this.redisService.getClient().del(stockKey(variantId));
    } catch (error) {
      this.logger.warn(
        `Không xóa được bộ đếm tồn kho của biến thể ${variantId} trên Redis: ${describeError(error)}`,
      );
    }
  }

  private async tryReserve(key: string, quantity: number): Promise<number> {
    const raw = await this.redisService
      .getClient()
      .eval(RESERVE_SCRIPT, 1, key, quantity);
    const result = Number(raw);
    if (!Number.isInteger(result)) {
      throw new Error(`Kết quả giữ hàng từ Redis không hợp lệ: ${String(raw)}`);
    }
    return result;
  }

  /** Tồn kho hiện tại trong PostgreSQL. Không có bản ghi inventory = 0. */
  private async readDbStock(variantId: string): Promise<number> {
    const inventory = await this.prisma.inventory.findUnique({
      where: { productVariantId: variantId },
      select: { stock: true },
    });

    if (!inventory) {
      // Sản phẩm tạo qua API hiện chưa tự sinh bản ghi inventory.
      this.logger.warn(
        `Biến thể ${variantId} chưa có bản ghi inventory, coi như tồn kho = 0`,
      );
      return 0;
    }
    return Math.max(0, inventory.stock);
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
