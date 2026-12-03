import { supabase } from '@/integrations/supabase/client';
export const LISTING_SECTIONS = [
  { value: 'new', label: 'منتجات جديدة' },
  { value: 'used', label: 'منتجات مستعملة' },
  { value: 'wholesale', label: 'بيع بالجملة' },
] as const;
export type ListingSection = typeof LISTING_SECTIONS[number]['value'];
export const listingSection = (value: unknown): ListingSection => value === 'used' || value === 'wholesale' ? value : 'new';
export const CONDITIONS = [
  { value: 'new', label: 'جديد' }, { value: 'like_new', label: 'كالجديد' },
  { value: 'good', label: 'حالة جيدة' }, { value: 'fair', label: 'حالة مقبولة' },
] as const;
export interface WholesaleTier { min_quantity: number; unit_price: number }
export interface ListingFields {
  listing_section: ListingSection; product_condition: string; listing_governorate: string;
  wholesale_unit_price: string; wholesale_tiers: { min_quantity: string; unit_price: string }[];
}
export const emptyListingFields = (): ListingFields => ({ listing_section: 'new', product_condition: 'new', listing_governorate: '', wholesale_unit_price: '', wholesale_tiers: [] });
export const listingFromProduct = (p: { listing_section?: unknown; product_condition?: string; listing_governorate?: string | null; wholesale_unit_price?: number | null; wholesale_tiers?: unknown }): ListingFields => ({
  listing_section: listingSection(p.listing_section), product_condition: p.product_condition ?? 'new', listing_governorate: p.listing_governorate ?? '',
  wholesale_unit_price: p.wholesale_unit_price == null ? '' : String(p.wholesale_unit_price),
  wholesale_tiers: Array.isArray(p.wholesale_tiers) ? p.wholesale_tiers.map(t => ({ min_quantity: String(t.min_quantity), unit_price: String(t.unit_price) })) : [],
});
export function listingColumns(v: ListingFields, individualPrice: number, minimum: number) {
  if (v.listing_section === 'used' && v.product_condition === 'new') throw new Error('اختر حالة المنتج المستعمل');
  const unit = Number(v.wholesale_unit_price);
  const tiers = v.wholesale_tiers.map(t => ({ min_quantity: Number(t.min_quantity), unit_price: Number(t.unit_price) })).sort((a,b) => a.min_quantity-b.min_quantity);
  if (v.listing_section === 'wholesale') {
    if (!Number.isFinite(unit) || unit <= 0 || unit > individualPrice) throw new Error('سعر الجملة يجب أن يكون أكبر من صفر ولا يتجاوز سعر القطعة');
    if (!Number.isInteger(minimum) || minimum < 1) throw new Error('أدخل الحد الأدنى للطلب');
    if (tiers.length > 30 || new Set(tiers.map(t=>t.min_quantity)).size !== tiers.length || tiers.some(t => !Number.isInteger(t.min_quantity) || t.min_quantity < minimum || !Number.isFinite(t.unit_price) || t.unit_price <= 0 || t.unit_price > unit)) throw new Error('تحقق من كميات وأسعار الجملة؛ الكميات غير مكررة والأسعار لا تتجاوز سعر الجملة الأساسي');
  }
  return { listing_section: v.listing_section, product_condition: v.listing_section === 'new' ? 'new' : v.product_condition,
    listing_governorate: v.listing_governorate || null,
    wholesale_unit_price: v.listing_section === 'wholesale' ? unit : null,
    wholesale_tiers: v.listing_section === 'wholesale' ? tiers : [],
  };
}
export async function quoteListingPrice(id: string, quantity: number, variant?: string | null) {
  const { data, error } = await supabase.rpc('quote_listing_price', { _product_id: id, _quantity: quantity, _variant_id: variant ?? undefined });
  if (error) throw error;
  const row = data?.[0];
  if (!row) throw new Error('تعذر احتساب السعر');
  return { unit_price: Number(row.unit_price), line_total: Number(row.line_total), currency: row.currency };
}
