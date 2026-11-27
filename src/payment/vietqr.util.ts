// Tính toán tiền hoa hồng
export function calculateSplitAmounts(
  grossAmount: number,
  commissionRate: number,
): {
  grossAmount: number;
  commissionFee: number;
  shopNetAmount: number;
} {
  const safeGross = Math.max(0, Math.round(grossAmount));
  const safeRate = Math.min(1, Math.max(0, commissionRate));
  const commissionFee = Math.round(safeGross * safeRate);
  const shopNetAmount = Math.max(0, safeGross - commissionFee);

  return {
    grossAmount: safeGross,
    commissionFee,
    shopNetAmount,
  };
}

// Tạo 1 link ảnh QR và điền sẵn só tiền cần thanh toán
export function buildVietQrUrl(params: {
  bankCode: string;
  accountNumber: string;
  accountName: string;
  amount: number;
  addInfo: string;
  template?: string;
}): string {
  const bankCode = params.bankCode.trim().toUpperCase();
  const accountNumber = params.accountNumber.trim();
  const template = params.template ?? 'compact2';
  const amount = Math.max(0, Math.round(params.amount));
  const addInfo = encodeURIComponent(params.addInfo.trim());
  const accountName = encodeURIComponent(params.accountName.trim());

  return `https://img.vietqr.io/image/${bankCode}-${accountNumber}-${template}.png?amount=${amount}&addInfo=${addInfo}&accountName=${accountName}`;
}
