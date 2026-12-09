export interface ModulePermFlags {
  can_view: boolean;
  can_create: boolean;
  can_edit: boolean;
  can_delete: boolean;
  can_approve: boolean;
  can_reverse: boolean;
}

export interface VendorUserProfile {
  id: string;
  vendor_id: string;
  auth_user_id: string;
  role_id: string;
  role_name: string;
  full_name: string;
  email: string;
  is_owner: boolean;
  default_shop_id: string | null;
  default_cash_account_id: string | null;
  max_discount_percent: number;
  allowed_shop_ids: string[];
  permissions: Record<string, ModulePermFlags>;
}

export interface VendorShop {
  id: string;
  vendor_id: string;
  shop_code: string;
  shop_name: string;
  qr_slug: string;
  per_page_bw: number;
  per_page_color: number;
  per_page_bw_duplex?: number | null;
  per_page_color_duplex?: number | null;
  duplex_discount_percent: number;
  legal_surcharge_per_page: number;
  photo_paper_per_page: number;
  default_download_format?: 'ORIGINAL' | 'PDF' | 'DOCX' | 'PPTX';
  supported_paper_sizes: string[];
  job_id_mode: 'SCREEN_ONLY' | 'HEADER_STAMP' | 'FOOTER_TASK_END' | 'BANNER_SLIP';
  rush_hour_mode_enabled?: boolean;
  online_payment_enabled: boolean;
  auto_print_on_online_pay: boolean;
  allow_customer_name_optional: boolean;
  settings_version: number;
  is_active: boolean;
}

export interface VendorSubscriptionStatus {
  plan_name: string | null;
  start_date: string | null;
  end_date: string | null;
  subscription_status: string | null;
  balance_amount: number | null;
  is_service_allowed: boolean;
}

export interface CoaAccount {
  id?: string;
  account_id?: string;
  account_code: string;
  account_name: string;
  account_category: 'CASH' | 'BANK_WALLET' | 'INCOME' | 'EXPENSE' | 'RECEIVABLE' | 'PAYABLE' | 'EQUITY';
  normal_balance: 'DEBIT' | 'CREDIT';
  opening_balance: number;
  total_debits?: number;
  total_credits?: number;
  current_balance?: number;
  is_active: boolean;
}

export interface AccountMappingSetting {
  id: string;
  shop_id: string | null;
  default_income_account_id: string;
  default_color_income_account_id: string | null;
  default_cash_account_id: string;
  default_bank_account_id: string | null;
  default_discount_account_id: string | null;
}

export interface QueueJobRow {
  job_id: string;
  id?: string;
  shop_id: string;
  customer_display_label: string;
  token_number: number;
  status: string;
  payment_mode: string;
  payment_status: string;
  total_pages: number;
  color_pages: number;
  bw_pages: number;
  copies: number;
  is_color: boolean;
  is_duplex: boolean;
  paper_size: string;
  gross_amount: number;
  discount_amount: number;
  net_payable: number;
  assigned_printer_name: string | null;
  waiting_seconds?: number;
  file_count?: number;
  source_formats?: string | null;
  stored_formats?: string | null;
  voucher_id?: string | null;
}

export interface ShopPrinterRow {
  id: string;
  shop_id: string;
  os_printer_name: string;
  display_name: string;
  priority: number;
  printer_type?: 'COLOR' | 'BW';
  is_color: boolean;
  supported_paper_sizes: string[];
  supports_duplex: boolean;
  max_queue_threshold: number;
  is_enabled: boolean;
  is_default_fallback: boolean;
  spooler_status: string;
  work_offline: boolean;
  jobs_in_queue: number;
  last_heartbeat_at: string | null;
}

export interface VoucherLedgerRow {
  voucher_id: string;
  voucher_no: string;
  voucher_type: 'RECEIPT' | 'PAYMENT' | 'PRINT_SALE' | 'REVERSAL';
  voucher_date: string;
  cash_bank_account: string;
  counter_account: string;
  gross_amount: number;
  discount_amount: number;
  net_amount: number;
  payment_channel: string;
  party_name: string | null;
  narration: string | null;
  customer_display_label: string | null;
  created_by_name: string | null;
  is_reversed: boolean;
  reversal_reason: string | null;
}

export interface DailyReportRow {
  summary_date: string;
  completed_jobs: number;
  total_bw_pages: number;
  total_color_pages: number;
  total_discounts: number;
  total_receipts: number;
  total_payments: number;
  net_cashflow: number;
}

export interface WeeklyReportRow {
  week_start_date: string;
  completed_jobs: number;
  total_bw_pages: number;
  total_color_pages: number;
  total_receipts: number;
  total_payments: number;
  net_cashflow: number;
}

export interface MonthlyReportRow {
  year_month: string;
  completed_jobs: number;
  total_bw_pages: number;
  total_color_pages: number;
  total_receipts: number;
  total_payments: number;
  net_cashflow: number;
}

export interface PeakHourRow {
  day_of_week: number;
  hour_of_day: number;
  total_jobs_submitted: number;
  completed_jobs: number;
  total_pages_printed: number;
  total_revenue: number;
}

export interface VendorBootstrapData {
  user: VendorUserProfile;
  shops: VendorShop[];
  subscription: VendorSubscriptionStatus | null;
  coa: CoaAccount[];
  accountSettings: AccountMappingSetting[];
}

export const PRINT_AGENT_DOWNLOAD_LINKS = {
  folderUrl: 'https://drive.google.com/drive/folders/134sMirBmskyhEaPmHBaLXIje-Zqesei9?usp=sharing',
  fileViewUrl: 'https://drive.google.com/file/d/1idco2aoECc-H0FkbF7Zw1kZmYMXaiieV/view?usp=drive_link',
  directDownloadUrl: 'https://drive.google.com/uc?export=download&id=1idco2aoECc-H0FkbF7Zw1kZmYMXaiieV'
} as const;
