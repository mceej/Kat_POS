export type Role = 'admin' | 'manager' | 'cashier';
export type PaymentMethod = 'cash' | 'card' | 'ewallet' | 'other';
export type DiscountType = 'none' | 'percent' | 'amount';

export interface Profile {
  id: string;
  username: string;
  full_name: string;
  role: Role;
  branch_id: string;
  is_active: boolean;
  created_at: string;
}

export interface Category {
  id: string;
  name: string;
  sort_order: number;
  is_active: boolean;
}

export interface Product {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  description: string;
  category_id: string | null;
  price: number;
  low_stock_level: number;
  is_active: boolean;
}

/** A row of the stock_report view: product plus its stock in one store. */
export interface StockRow {
  product_id: string;
  sku: string;
  barcode: string | null;
  name: string;
  price: number;
  low_stock_level: number;
  is_active: boolean;
  category_id: string | null;
  category_name: string | null;
  branch_id: string;
  quantity: number;
  is_low: boolean;
  retail_value: number;
  updated_at: string;
  avg_cost: number | null; // managers only; empty for cashiers
  last_cost: number | null;
  value_at_cost: number | null;
}

export interface SaleItem {
  id: string;
  sale_id: string;
  line_no: number;
  product_id: string;
  product_name: string;
  sku: string;
  unit_price: number;
  quantity: number;
  line_total: number;
  discount_share: number;
  net_total: number;
  refunded_quantity: number;
  refunded_amount: number;
}

export interface Sale {
  id: string;
  branch_id: string;
  receipt_no: number;
  business_date: string;
  cashier_id: string;
  cashier_name?: string;
  status: 'completed' | 'voided';
  subtotal: number;
  discount_type: DiscountType;
  discount_value: number;
  discount: number;
  total: number;
  refunded_total: number;
  payment_method: PaymentMethod;
  payment_reference: string | null;
  cash_received: number | null;
  change_given: number | null;
  created_at: string;
  voided_at: string | null;
  voided_by: string | null;
  void_reason: string | null;
  items?: SaleItem[];
}

export interface RefundItem {
  id: string;
  sale_item_id: string;
  quantity: number;
  amount: number;
  back_to_stock: boolean;
  product_name?: string;
  sku?: string;
  unit_price?: number;
}

export interface Refund {
  id: string;
  refund_no: number;
  sale_id: string;
  receipt_no?: number;
  business_date: string;
  total: number;
  payment_method: PaymentMethod;
  reason: string;
  created_by: string;
  created_by_name?: string;
  created_at: string;
  items?: RefundItem[];
}

export interface Supplier {
  id: string;
  name: string;
  phone: string;
  notes: string;
  is_active: boolean;
}

export interface PurchaseItem {
  id: string;
  line_no: number;
  product_id: string;
  product_name: string;
  sku: string;
  packs: number;
  pack_size: number;
  quantity: number;
  unit_cost: number;
  line_cost: number;
}

export interface Purchase {
  id: string;
  purchase_no: number;
  supplier_id: string | null;
  supplier_name?: string | null;
  supplier_ref: string | null;
  purchase_date: string;
  total_cost: number;
  notes: string;
  status: 'completed' | 'voided';
  created_by: string;
  created_by_name?: string;
  created_at: string;
  voided_at: string | null;
  void_reason: string | null;
  items?: PurchaseItem[];
}

export const PAYMENT_LABELS: Record<PaymentMethod, string> = {
  cash: 'Cash',
  card: 'Card',
  ewallet: 'E-wallet',
  other: 'Other',
};

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Administrator',
  manager: 'Manager',
  cashier: 'Cashier',
};
