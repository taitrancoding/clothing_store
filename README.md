# Shoppi – Multi-Vendor Fashion Marketplace API

![Node.js](https://img.shields.io/badge/Node.js-22-339933?logo=nodedotjs&logoColor=white)
![NestJS](https://img.shields.io/badge/NestJS-10-E0234E?logo=nestjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![Prisma](https://img.shields.io/badge/Prisma-7-2D3748?logo=prisma&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)

Backend cho sàn thương mại điện tử thời trang nhiều người bán. Mỗi người bán vận hành một shop riêng; khách mua hàng từ nhiều shop trong một lần đặt; sàn thu tiền, giữ hoa hồng và chi trả lại cho shop.

Repo này chỉ chứa backend. Ứng dụng web (React + Vite) nằm ngoài repo và gọi API qua `/api`.

## Mục lục

- [Tính năng](#tính-năng)
- [Công nghệ](#công-nghệ)
- [Chạy trên máy local](#chạy-trên-máy-local)
- [Biến môi trường](#biến-môi-trường)
- [API](#api)
- [Kiến trúc](#kiến-trúc)
- [Triển khai production](#triển-khai-production)
- [Kiểm thử](#kiểm-thử)
- [Giới hạn hiện tại và hướng phát triển](#giới-hạn-hiện-tại-và-hướng-phát-triển)

## Tính năng

| Vai trò | Làm được gì |
|---|---|
| **Khách (USER)** | Đăng ký và xác thực email bằng OTP, quản lý địa chỉ, tìm và lọc sản phẩm, giỏ hàng nhiều shop, đặt cả giỏ hoặc các dòng được chọn, thanh toán COD hoặc chuyển khoản VietQR, hủy đơn trước khi giao, đánh giá sản phẩm đã nhận |
| **Người bán (SELLER)** | Đăng ký shop, quản lý sản phẩm, biến thể size/màu, ảnh và tồn kho, xem đơn của shop, trả lời đánh giá, xem doanh thu, đối soát và lịch sử chi trả |
| **Vận hành (MANAGER)** | Quản lý danh mục và thương hiệu, cập nhật trạng thái đơn hàng |
| **Quản trị (ADMIN)** | Toàn bộ quyền của MANAGER, cùng với duyệt shop, quản lý người dùng, xác nhận thanh toán, tạo và hoàn tất đợt chi trả, xem thống kê toàn sàn |

Các điểm kỹ thuật chính:

- **Không bán vượt tồn kho.** Kiểm tra và trừ kho nằm trong cùng một câu `UPDATE ... WHERE stock >= quantity`, chạy chung transaction với việc tạo đơn.
- **Tách đơn theo shop.** Một lần đặt hàng tạo một đơn cho mỗi shop; tất cả cùng thành công hoặc cùng rollback.
- **Chống race condition.** Hủy đơn, xác nhận thanh toán và tạo đợt chi trả khóa dòng `orders` bằng `SELECT ... FOR UPDATE`, rồi đọc lại dữ liệu trước khi ghi.
- **Bảo vệ phiên đăng nhập.** Access token sống 15 phút. Refresh token nằm trong cookie `HttpOnly`, được xoay vòng và phát hiện dùng lại.
- **Kiểm tra quyền sở hữu.** Ngoài vai trò, người bán chỉ sửa được sản phẩm và tồn kho của shop mình; khách chỉ thanh toán và hủy được đơn của mình.

## Công nghệ

| Thành phần | Sử dụng |
|---|---|
| Runtime | Node.js, TypeScript 5 |
| Framework | NestJS 10 |
| Database | PostgreSQL 16, Prisma 7 (`@prisma/adapter-pg`) |
| Xác thực | JWT (HS256), bcrypt, OTP qua email (Resend) |
| Tài liệu API | Swagger / OpenAPI |
| Kiểm thử | Jest, Supertest |
| Môi trường local | Docker Compose |

## Chạy trên máy local

**Cần có:** Node.js `22.12+` (hoặc `20.19+`, `24+`), npm, Docker và Docker Compose.

**1. Lấy mã nguồn và cài thư viện**

```bash
git clone https://github.com/taitrancoding/clothing_store.git
cd clothing_store
npm ci
```

**2. Chạy PostgreSQL**

```bash
docker compose up -d postgres
```

**3. Tạo file `.env`** ở thư mục gốc của repo:

```dotenv
NODE_ENV=development
PORT=8000
DATABASE_URL=postgresql://clothing:clothing@localhost:5432/clothing_store?schema=public

JWT_ACCESS_SECRET=thay-bang-chuoi-ngau-nhien-1
JWT_REFRESH_SECRET=thay-bang-chuoi-ngau-nhien-2
OTP_PEPPER=thay-bang-chuoi-ngau-nhien-3

# 5173: ứng dụng web. 8000: để đăng nhập được ngay trên Swagger
CORS_ALLOWED_ORIGINS=http://localhost:5173,http://localhost:8000

# Để trống thì API vẫn chạy nhưng không gửi được email OTP
RESEND_API_KEY=
MAIL_FROM=
```

Chạy lệnh sau ba lần để có ba chuỗi ngẫu nhiên khác nhau:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

**4. Tạo bảng và chạy API**

```bash
npx prisma migrate deploy
npm run start:dev
```

| Địa chỉ | Nội dung |
|---|---|
| http://localhost:8000/api | API (trả về `Hello World!` khi đang chạy) |
| http://localhost:8000/docs | Swagger UI |
| http://localhost:8000/docs-json | Đặc tả OpenAPI |

### Tạo tài khoản quản trị đầu tiên

1. Mở Swagger, gọi `POST /api/auth/register` để tạo tài khoản. Mật khẩu cần có chữ hoa, chữ số và ký tự đặc biệt.
2. Cấp quyền ADMIN trong database. Lệnh này cũng đánh dấu email đã xác thực, nên không cần OTP:

   ```bash
   docker exec -it clothing-postgres psql -U clothing -d clothing_store
   ```

   ```sql
   UPDATE "User" SET roles = '{ADMIN}', email_verified_at = now()
   WHERE email = 'admin@example.com';
   ```

3. Gọi `POST /api/auth/login` với header `X-Shoppi-Client: web`, chép `accessToken` vào nút **Authorize**.
4. Khai báo tài khoản ngân hàng nhận tiền của sàn bằng `PUT /api/payments/platform/bank-account`. Khi chưa có tài khoản này, mọi yêu cầu tạo thanh toán (kể cả COD) trả lỗi 503.

## Biến môi trường

| Biến | Bắt buộc | Mặc định | Ý nghĩa |
|---|---|---|---|
| `NODE_ENV` | Có | | `development`, `test` hoặc `production` |
| `DATABASE_URL` | Có | | Chuỗi kết nối PostgreSQL |
| `JWT_ACCESS_SECRET` | Có | | Khóa ký access token |
| `JWT_REFRESH_SECRET` | Có | | Khóa ký refresh token, khác khóa trên |
| `OTP_PEPPER` | Nên có | `JWT_ACCESS_SECRET` | Khóa băm mã OTP |
| `PORT` | Nên có | `3000` | Cổng của API |
| `CORS_ALLOWED_ORIGINS` | Production | `http://localhost:5173` | Các origin được phép, cách nhau bằng dấu phẩy, không có `/` ở cuối. Production chỉ nhận `https` |
| `AUTH_COOKIE_PATH` | Production | `/api/auth` | Đường dẫn công khai của các API xác thực |
| `RESEND_API_KEY` | Production | | Khóa Resend để gửi OTP. Thiếu thì người dùng mới không xác thực được email |
| `MAIL_FROM` | Không | `Clothing Store <onboarding@resend.dev>` | Người gửi email |
| `UPLOAD_DIR` | Không | `uploads` | Thư mục lưu ảnh tải lên |

<details>
<summary>Tùy chỉnh cookie và phiên đăng nhập</summary>

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `AUTH_COOKIE_NAME` | `shoppi_rt_dev`; production: `__Secure-shoppi_rt` | Tên cookie refresh token |
| `AUTH_COOKIE_SECURE` | `false`; production luôn là `true` | Chỉ gửi cookie qua HTTPS |
| `AUTH_COOKIE_SAMESITE` | `lax` | `lax` hoặc `strict` |
| `AUTH_SESSION_MAX_AGE_USER_SECONDS` | `2592000` (30 ngày) | Tuổi tối đa của phiên |
| `AUTH_SESSION_MAX_AGE_PRIVILEGED_SECONDS` | `604800` (7 ngày) | Tuổi tối đa của phiên có quyền cao |
| `AUTH_SESSION_MAX_ACTIVE` | `10` | Số phiên hoạt động tối đa mỗi tài khoản |
| `REFRESH_REUSE_GRACE_SECONDS` | `10` | Khoảng chấp nhận hai lần refresh gần như đồng thời |

</details>

Không commit file `.env`. File này đã nằm trong `.gitignore`.

## API

Mọi đường dẫn có tiền tố `/api`. Chi tiết request và response xem tại Swagger.

| Nhóm | Đường dẫn | Chức năng |
|---|---|---|
| Xác thực | `/auth` | Đăng ký, đăng nhập, OTP, refresh, đăng xuất, đặt lại mật khẩu |
| Người dùng | `/users`, `/addresses` | Hồ sơ, địa chỉ giao hàng, quản lý người dùng (ADMIN) |
| Shop | `/shops` | Trang shop công khai, đăng ký, cập nhật, duyệt shop (ADMIN) |
| Sản phẩm | `/products`, `/categories`, `/brands`, `/seller/products` | Danh sách, tìm kiếm, lọc, quản lý sản phẩm |
| Tồn kho | `/inventory` | Xem và điều chỉnh tồn kho theo biến thể (SELLER) |
| Mua hàng | `/cart`, `/orders` | Giỏ hàng, đặt hàng, hủy đơn, đơn của shop |
| Thanh toán | `/payments` | VietQR, xác nhận thanh toán, đối soát, chi trả |
| Khác | `/reviews`, `/upload`, `/seller/stats`, `/admin/stats` | Đánh giá, tải ảnh, thống kê |

Ví dụ:

```bash
curl "http://localhost:8000/api/products?search=ao&minPrice=100000&limit=12"
```

- API cần đăng nhập nhận header `Authorization: Bearer <accessToken>`.
- Các API xác thực được bảo vệ CSRF, như đăng nhập, cần header `X-Shoppi-Client: web` và `Origin` nằm trong `CORS_ALLOWED_ORIGINS`.
- Giới hạn chung: 100 request mỗi phút cho mỗi IP trên từng endpoint. Vượt quá trả về 429.
- Ảnh tải lên nhận JPG, PNG, WebP, tối đa 5 MB mỗi file, phục vụ tại `/uploads`.

## Kiến trúc

Modular Monolith: một codebase, một tiến trình, chia module theo nghiệp vụ.

```text
.
├── prisma/
│   ├── schema.prisma      # Mô hình dữ liệu
│   └── migrations/        # Lịch sử thay đổi database
├── src/
│   ├── auth/              # JWT, phiên, OTP, CSRF, phân quyền
│   ├── users/  address/   # Người dùng, địa chỉ
│   ├── shop/              # Đăng ký và duyệt shop
│   ├── products/  category/  brand/
│   ├── inventory/         # Tồn kho
│   ├── cart/  order/      # Giỏ hàng, đặt hàng, hủy đơn
│   ├── payment/           # Thanh toán, hoa hồng, chi trả
│   ├── review/  upload/  stats/
│   ├── app.setup.ts       # CORS, cookie, validation, tiền tố /api
│   └── main.ts
├── docker-compose.yml
└── prisma7.config.ts
```

Luồng mua hàng và đối soát:

```mermaid
flowchart LR
    A[Giỏ hàng nhiều shop] --> B[Đặt hàng: trừ kho, tách đơn]
    B --> C[Đơn shop A]
    B --> D[Đơn shop B]
    C --> E[Khách tạo thanh toán cho từng đơn]
    D --> E
    E --> F[Giao hàng]
    F --> G[Đối soát: trừ hoa hồng]
    G --> H[Chi trả cho shop]
```

Trạng thái đơn: `PENDING → PROCESSING → SHIPPED → DELIVERED`. Đơn hủy được khi còn `PENDING` hoặc `PROCESSING`. Đơn chuyển khoản phải được xác nhận thanh toán trước khi giao.

## Triển khai production

**Cần có:** một máy chủ Node.js, PostgreSQL 16, tên miền có HTTPS và khóa Resend.

**1. Khai báo biến môi trường.** Ngoài các biến bắt buộc ở trên:

```dotenv
NODE_ENV=production
CORS_ALLOWED_ORIGINS=https://shop.example.com
AUTH_COOKIE_PATH=/api/auth
UPLOAD_DIR=/var/lib/shoppi/uploads
```

Thiếu `CORS_ALLOWED_ORIGINS` hoặc `AUTH_COOKIE_PATH`, ứng dụng sẽ từ chối khởi động.

**2. Build và chạy**

```bash
npm ci --include=dev
npm run build
npx prisma migrate deploy
npm prune --omit=dev
npm run start:prod
```

Dùng systemd, PM2 hoặc công cụ tương đương để tự khởi động lại tiến trình.

**3. Đặt web và API trên cùng một origin.** Lớp chống CSRF từ chối đăng nhập và refresh từ origin khác, nên API không chạy được với web ở tên miền riêng, ví dụ `api.example.com`. Ví dụ với Nginx:

```nginx
server {
    listen 443 ssl;
    server_name shop.example.com;
    # ssl_certificate     ...;
    # ssl_certificate_key ...;

    client_max_body_size 55m;   # tối đa 10 ảnh x 5 MB

    root /var/www/shoppi-web;
    location / {
        try_files $uri /index.html;
    }

    location ~ ^/(api|uploads)/ {
        proxy_pass http://127.0.0.1:8000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Cấu hình này không mở `/docs` ra internet.

**Kiểm tra trước khi mở cho người dùng**

- [ ] Các khóa JWT và `OTP_PEPPER` là chuỗi ngẫu nhiên, khác với môi trường local
- [ ] Database không dùng mật khẩu trong `docker-compose.yml` và không mở cổng ra internet
- [ ] `UPLOAD_DIR` nằm trên ổ đĩa bền vững và được sao lưu cùng database
- [ ] Đã sao lưu database trước khi chạy `prisma migrate deploy`
- [ ] Đã khai báo tài khoản ngân hàng nhận tiền của sàn
- [ ] Đăng ký, nhận OTP, đăng nhập và tải lại trang đều hoạt động trên tên miền thật

## Kiểm thử

```bash
npm test            # unit test
npm run test:cov    # kèm độ phủ
npm run lint        # ESLint, tự sửa file
```

## Giới hạn hiện tại và hướng phát triển

**Giới hạn hiện tại**

- Admin xác nhận chuyển khoản thủ công, chưa có webhook ngân hàng.
- Mỗi shop là một đơn độc lập và được thanh toán riêng, chưa có đơn cha gộp cả lần mua.
- Chỉ nên chạy một tiến trình: cache và bộ đếm giới hạn request nằm trong bộ nhớ, ảnh lưu trên đĩa. Redis có trong Docker Compose nhưng ứng dụng chưa dùng.
- Ứng dụng chưa đọc IP thật từ reverse proxy, nên sau Nginx mọi người dùng chung một hạn mức 100 request mỗi phút trên từng endpoint. Cần cấu hình `trust proxy` trước khi có nhiều người dùng.
- Bốn bộ test cũ của `auth` và `users` đang lỗi khi chạy `npm test`.

**Dự kiến**

- Đơn cha, thanh toán một lần cho nhiều shop, đối soát tự động qua webhook
- Vận chuyển, đổi trả và hoàn tiền, voucher, flash sale
- Redis, BullMQ, CI/CD, giám sát
- Tìm kiếm ngữ nghĩa, gợi ý sản phẩm và trợ lý marketing bằng AI

## Giấy phép

Dự án cá nhân, chưa cấp giấy phép mã nguồn mở (`UNLICENSED`).
