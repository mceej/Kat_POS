// Turns any error into a short sentence a cashier can act on.

export interface AppError {
  message: string;
  code?: string; // our code from the database HINT, e.g. INSUFFICIENT_STOCK
  detail?: Record<string, unknown>;
  network?: boolean;
}

export function isNetworkError(e: unknown): boolean {
  const m = String((e as { message?: string })?.message ?? e).toLowerCase();
  return m.includes('failed to fetch') || m.includes('networkerror') || m.includes('load failed') || m.includes('network request failed');
}

export function toAppError(e: unknown): AppError {
  if (isNetworkError(e)) {
    return { message: 'No connection to the server. Check the internet and try again.', network: true };
  }
  const err = e as { message?: string; hint?: string; details?: string; code?: string };
  let detail: Record<string, unknown> | undefined;
  if (err?.details) {
    try {
      detail = JSON.parse(err.details);
    } catch {
      /* not JSON */
    }
  }
  const code = err?.hint || undefined;
  let message = err?.message || 'Something went wrong. Please try again.';
  if (err?.code === '23505') message = friendlyDuplicate(message);
  if (err?.code === '42501') message = 'You do not have permission to do that.';
  if (err?.code === 'PGRST301' || /jwt expired/i.test(message)) message = 'Your session has ended. Please sign in again.';
  return { message, code, detail };
}

function friendlyDuplicate(m: string): string {
  if (m.includes('products_sku_key')) return 'Another product already uses that SKU.';
  if (m.includes('products_barcode_key')) return 'Another product already uses that barcode.';
  if (m.includes('categories_name_key')) return 'A category with that name already exists.';
  return 'That value is already in use.';
}

export const errorMessage = (e: unknown) => toAppError(e).message;
